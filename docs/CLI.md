# Command line

The agent binary doubles as a small client: `mqtt-system-agent event ...` publishes one event
and exits; `mqtt-system-agent migrate-dhcp-hosts` moves the hand-written DHCP reservations once.

```
mqtt-system-agent [--config <path>] event <type> [options]
node bin/mqtt-system-agent.js ...            # from a checkout, after `npm run build`
```

Every invocation except `migrate-dhcp-hosts` first loads the configuration (`--config <path>`, otherwise
`config/agent.yaml` relative to the **current directory**; the installed package keeps its file at
`/opt/mqtt-system-agent/config/agent.yaml`, so pass `--config` when you are not in
`/opt/mqtt-system-agent`). The broker host, port, TLS settings and `base_topic` come from that
file, with the host settings `/etc/mqtt-system-agent/agent.yaml` laid over it. The broker
account comes from `MQTT_USERNAME` and `MQTT_PASSWORD` in the caller's environment (the packaged
configuration names none): from a shell, load them first, e.g. `sudo sh -c 'set -a;
. /etc/mqtt-system-agent.env; exec mqtt-system-agent ...'`.
A configuration error prints `Configuration error: ...` and exits with status 1.

## `event`

Publishes one event to the broker and exits.

| Option | Meaning |
|---|---|
| `<type>` (positional) or `--type <type>` | Required. Event type, copied to the `type` field. |
| `--payload '<json>'` | Optional JSON object. Its keys are merged at the top level of the event, after `type` and `timestamp`, so they can override them. Invalid JSON is an error. |
| `--id <id>` | Optional. Copied to the event as `id` and used as the device id in the topic. Without it the event is published once per entry of `device_info.identifiers`. |
| `--severity <value>` | Optional. Copied to the event as `severity`. |
| `--config <path>` | Configuration file (see above). |

The event is a JSON object `{ "type": ..., "timestamp": <ISO 8601>, ...payload }`. For each
target id the command publishes, with a connection that has no last will (so disconnecting does
not mark the agent offline):

1. a retained discovery message creating the sensor `<id>_event` on
   `homeassistant/sensor/<id>/event/config` (the topic segments are made legal by
   `discoveryTopic()`), and
2. the event itself, retained, QoS 1, on `<base_topic>/<id>/event`.

On success it prints `Event sent: {...}` and exits 0; on error it prints the message and exits 1.

```bash
mqtt-system-agent --config /opt/mqtt-system-agent/config/agent.yaml \
  event backup_done --severity info --payload '{"duration_s": 42}'
```

The sensor state is the event `type`; the other fields are its attributes. See
[ALERTS.md](ALERTS.md).

## `migrate-dhcp-hosts`

One-time move of the hand-written `dhcp-host=MAC,IP` lines of
`/etc/NetworkManager/dnsmasq-shared.d/domain.conf` into the reservation directory the agent owns,
`/etc/dnsmasq-dhcp-hosts.d` (see [claude/dhcp-reservations.md](claude/dhcp-reservations.md)). It
reads no agent configuration, so it runs from any directory, without `--config`, and must run as
root.

```bash
sudo mqtt-system-agent migrate-dhcp-hosts --dry-run
sudo mqtt-system-agent migrate-dhcp-hosts --label 02:00:00:00:00:01='Office printer'
```

| Option | Meaning |
|---|---|
| `--dry-run` | Prints the plan (files it would write, `domain.conf` lines it would remove, labels it could not keep, files it leaves alone, conflicts) and writes nothing. |
| `--label <mac>=<text>` | Repeatable. The label of that MAC's reservation, in any script, instead of the comment above its line. The MAC may be in any usual notation and must have a `dhcp-host=` line. A text with a control, line break or bidi control character, or longer than 64 code points, is refused, never cut. |

Any other option or argument is refused (exit 1): a mistyped `--dryrun` must not run the real
migration. A comment is the default label; one that is a disabled config line, holds a control
character or is longer than 64 code points gives an empty label (never a cut one). Each is listed
with its comment in full, so the operator can pass a `--label` instead.

It refuses, writing nothing (exit 1), when:

- `domain.conf` has no `dhcp-hostsdir=/etc/dnsmasq-dhcp-hosts.d` line: dnsmasq would not read the
  files and the removed lines would be lost;
- a `dhcp-host=` line cannot be read, a MAC appears twice, an address is given to two MACs, or an
  address has leading zeros;
- the directory already holds another address for a MAC, or the address for another MAC;
- a file of the directory that is not a reservation file (one that does not parse, or is named
  after another MAC than the one it holds) bears a planned name, or names a migrated MAC or
  address;
- a file of the directory cannot be read (the error is printed).

Otherwise it copies `domain.conf` to `/var/backups/nivuus/domain.conf.backup-dhcp-<time>` (outside
every directory dnsmasq loads), writes one file per reservation (0644), rewrites `domain.conf`
(same mode) and runs `dnsmasq --test` on its directory. If anything fails it rolls back: it
restores `domain.conf` **and its times** (a newer mtime would make every running dnsmasq read as
stale and the agent refuse every change until the LAN restarts), removes the files it wrote, tests
again and prints each step's outcome. The backup is kept either way. `dnsmasq --test` does not read
the reservation files; a running dnsmasq keeps the old lines until the LAN connections restart.

## Other commands

`event` and `migrate-dhcp-hosts` are the only CLI commands: `mqtt-system-agent alert` exits with
status 1. Alerts come from the features themselves (see [ALERTS.md](ALERTS.md)).
