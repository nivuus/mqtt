# MQTT System Agent

A TypeScript agent that publishes the health of a Linux host to Home Assistant over MQTT
(Home Assistant MQTT Discovery) and drives a few host controls (virtual machine, firewalld
zones, Wi-Fi access points, PPPoE credentials, service restarts, guest VPN). Changes to the host
made from Home Assistant through admin-only actions on a local WebSocket channel (`admin.*`,
`src/features/admin/`): on MQTT, Home Assistant is one client and cannot tell an administrator
from any other user, so the broker denies it the matching command topics, which the agent still
serves for other clients ([docs/claude/command-security.md](docs/claude/command-security.md)). It is
packaged as a Debian package and runs as a systemd service (`mqtt-system-agent.service`, as
root, because it drives `firewall-cmd`, `hostapd`, `virsh`, `nmcli` and similar tools).

All entities belong to one Home Assistant device, identified by `device_info.identifiers`
in the configuration (`nivuus` in the shipped file). The full entity list is in
[ENTITIES.md](ENTITIES.md).

The agent was extracted from `nivuus/installer`, which documents the host it runs on.

## What it does

Each capability is a *feature*, enabled and tuned in the `features:` section of
`config/agent.yaml`. The features known to the agent are those registered in
`src/core/Agent.ts`:

| Area | Features |
|---|---|
| Sensors | `cpu_temperature`, `cpu_load`, `memory_usage`, `network_stats`, `disk_usage`, `motherboard_temperature`, `gpu_monitoring`, `hardware_health`, `smart_status`, `systemd_services`, `connected_devices`, `kvm_split_lock_monitor` (kernel journal) |
| Updates | `apt_updates`, `docker_updates` |
| Controls | `firewalld_manager`, `hostapd_manager`, `vm_manager`, `pppoe_credentials`, `guest_vpn` |
| Security and events | `event_monitor` (fail2ban bans, SSH logins, syslog errors, ClamAV detections) |
| Windows guest (the console's `winvm` WinRM client) | `streaming_status`, `windows_disk_usage` |
| UPS | `ups_monitor` (Network UPS Tools; off in the shipped configuration) |

A feature listed under `features:` with `enabled: true` is started; a name the agent does not
know is logged as a warning and skipped. Recommended update intervals are discussed in
[docs/UPDATE_INTERVALS.md](docs/UPDATE_INTERVALS.md) (in French).

## Requirements

- Node.js 22 (the packaged binary is built with `pkg` for `node22-linux-x64`) for development.
- An MQTT broker reachable from the host and the Home Assistant MQTT integration pointed at it.
- For the `.deb`: `network-manager-openvpn`, `python3`, `iproute2` and `ieee-data` (declared
  as package dependencies in `scripts/package-deb.sh`).

## Build and install

```bash
npm install
npm run build              # tsc -> dist/
npm test                   # jest (agent) + node --test (ha-dashboard)
npm run package:deb        # needs fpm; version from the v* tags (docs/claude/packaging.md)
sudo dpkg -i mqtt-system-agent_*.deb
```

The package installs the executable to `/opt/mqtt-system-agent/mqtt-system-agent` (also copied
to `/usr/bin/mqtt-system-agent`), the packaged defaults to
`/opt/mqtt-system-agent/config/agent.yaml`, the unit `mqtt-system-agent.service`, and
`scripts/ups-shutdown.sh`. `postinst` enables and starts the unit on install and on upgrade.

An upgrade replaces the packaged `agent.yaml`: host settings go in
`/etc/mqtt-system-agent/agent.yaml` and secrets in the environment file (below).

To run from a checkout instead: `npm run build && npm start` (reads `config/agent.yaml` from
the current directory unless `--config <path>` is given).

## Configuration

The agent reads two YAML layers (`src/configLayers.ts`):

1. the defaults: `--config <path>`, otherwise `config/agent.yaml` relative to the current
   directory (the unit passes `--config /opt/mqtt-system-agent/config/agent.yaml`);
2. the host settings, laid over them: `/etc/mqtt-system-agent/agent.yaml` (or
   `--local-config <path>`), never shipped, so an upgrade never touches it. Mappings merge key
   by key, scalars and lists replace whole; a malformed file stops the agent.

`config/agent.yaml` is commented and is the reference. Sections:

- `mqtt`: `host`, `port`, `base_topic` (default `system_agent`), and
  optional TLS keys (`protocol`, `ca_file`, `cert_file`, `key_file`, `reject_unauthorized`).
- `device_info`: the Home Assistant device (`identifiers`, `name`, `manufacturer`, `model`).
  Do not change `identifiers` on a running installation: Home Assistant would create a second
  device and duplicate every entity.
- `websocket`: the local channel used by the Home Assistant `nivuus_wizard` integration
  (default `127.0.0.1:8766`, token authentication).
- `windows_vm`: `client`, the path of the console's `winvm`, which owns the guest address,
  account and password; the agent holds none of them.
- `features`: per-feature `enabled` flag and `update_interval_seconds` (or
  `check_interval_hours`), plus feature-specific keys.
- `logging.level`: `debug`, `info`, `warn` or `error`.

### Secrets

Keep secrets out of both YAML layers (`config.ts` still reads `mqtt.username`/`password` there,
but the environment wins and the packaged file is public). They are environment variables, kept in `/etc/mqtt-system-agent.env` (mode 600, never shipped). The packaged unit reads
that file with `EnvironmentFile=-` (optional: a missing file does not stop the unit).

| Variable | Use |
|---|---|
| `MQTT_USERNAME`, `MQTT_PASSWORD` | The agent's broker account. The packaged configuration names none; home-manager's install hook writes both on a fresh install. |
| `NIVUUS_WS_TOKEN` | WebSocket token, at least 32 characters. The shipped `CHANGE_ME_WIZARD_TOKEN` is never accepted: without a real token the WebSocket server refuses to start, the rest of the agent keeps running. |
| `NUT_USERNAME`, `NUT_PASSWORD` | UPS (NUT) account for the battery test. |

The Windows guest password is not the agent's: `winvm` reads the console's own secret.

The broker is expected to give each client its own account (Mosquitto Dynamic Security); create
an account for the agent that may publish under `system_agent/#` and `homeassistant/#`, and
subscribe to `homeassistant/status`.

## Topics

```
system_agent/<device_id>/status                    availability (online/offline, last will)
system_agent/<device_id>/<feature>/<entity>/state          entity state
system_agent/<device_id>/<feature>/<entity>/attributes     JSON attributes
system_agent/<device_id>/event                     last event sent by the CLI (see docs/CLI.md)
system_agent/<device_id>/alert                     alert sensor topic (see docs/ALERTS.md)
homeassistant/<component>/<device_id>/<unique_id>/config   discovery (retained)
```

When Home Assistant announces itself on `homeassistant/status`, the agent restarts every
feature so that non-retained states are published again.

## Command line

`mqtt-system-agent event ...` publishes an event to the broker; see [docs/CLI.md](docs/CLI.md).
Alerts and events as Home Assistant sensors: [docs/ALERTS.md](docs/ALERTS.md).

## Home Assistant dashboard

[`ha-dashboard/`](ha-dashboard/README.md) contains the "Serveur" dashboard strategy
(`custom:nivuus-server`) built on these entities.

## Development

Conventions for contributors and coding agents are in [CLAUDE.md](CLAUDE.md). Source files stay
under 500 lines. Adding a feature: extend `BaseFeature` (`src/core/BaseFeature.ts`),
implement `publishDiscovery()` and `update()`, register the class in `availableFeatures`
(`src/core/Agent.ts`) and add its section to `config/agent.yaml`.

## Licence

PolyForm Noncommercial 1.0.0, see [LICENSE.md](LICENSE.md).
