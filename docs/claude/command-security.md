# What an MQTT command may do

Recorded with the fixes of the 2026-11-16 audit. The command topics of this agent run as root.
**Nothing in the agent knows who published a message**: every broker account allowed to write
on `system_agent/#` reaches the handlers, and so does every Home Assistant user through HA's
own MQTT account (`mqtt.publish`, `button.press`, `text.set_value`, `select.select_option`).
The dashboard being admin-only hides the forms; it guards nothing.

Authorization (who may publish) is **not solved here**: it is a decision left to the owner,
see "Open decision" below. What the agent enforces on its own is what a single message may do.

## 1. Retained commands are dropped

A command is an event. Retained on a command topic, it is replayed by the broker on every
(re)subscription, so the agent would run it at each start and each reconnection.
`BaseFeature.listenToCommands()` drops retained messages and logs a warning naming the topic
when it is in the feature's own tree. Every handler that acts on the host uses it;
`listenToMessages()` is only for topics whose retained value is the point (`VmManager` reads
the retained discovery configs to withdraw stale VMs).

MQTT detail: the broker sets the retain flag only on messages sent *because of a new
subscription*. A message published retained while the agent is subscribed arrives with the flag
clear and runs once, like any command; its replays are dropped. To remove a leftover:
`mosquitto_pub -r -n -t <topic>`.

## 2. The firewall only opens zones proven local

`src/features/firewall/localZones.ts`, applied by `FirewallManager` when the command arrives
(firewalld's active zones + `ip -j addr show` + `ip -j -4|-6 route show table all`).

An interface is **local** when all of this holds, otherwise the change is refused:

- it exists in the kernel (`interface-unknown`: bound to a zone but absent, e.g. `ppp0` while
  the fallback link is down);
- it carries no default route in any routing table, IPv4 or IPv6, wide substitutes included
  (`0.0.0.0/1`, `2000::/3`) (`interface-uplink`: the WAN, the guest VPN tunnel in table 200);
- it has at least one IPv4 address (`interface-unaddressed`: the VLAN under a PPPoE link, an
  unplugged port: nothing shows what it faces);
- every IPv4 address is RFC 1918, loopback or link-local (`interface-public`; 100.64/10 is the
  provider's network and counts as public).

A bridge port is judged by its bridge. A zone is local when it has interfaces
(`zone-inactive` otherwise) and all are local. No zone or interface name is hardcoded.

| Command | Rule |
|---|---|
| `rule/set` `op: add` | only in a local zone |
| `rule/set` `op: remove` | any zone (closing never opens) |
| `<iface>_zone_select/set` | the interface is local **and** the destination zone is local |

So an uplink never changes zone, nothing is added to the zone that holds it, and no interface
joins an empty zone (an accept-all `trusted` is one). A refusal is answered on the last-action
sensor: `{ok: false, failed: "refused", detail: <reason code>, interface?}`; the dashboard
words the reason in the user's language (`zone.reason.*`, English and French today).

Consequences to know:

- **Port forwards and services of the uplink zone can no longer be added from the dashboard**;
  they can still be removed there. Adding one is done on the host (`firewall-cmd`) until an
  authorization scheme exists.
- A local zone that also holds an unaddressed interface (a spare port) is refused, and the
  answer names that interface. Remove it from the zone, or give the decision below an answer.
- Limit: an IPv6-only local interface cannot be proven local and is refused.
- If `ip` or `firewall-cmd` cannot be read, every addition and move is refused
  (`network-unreadable`).

## 3. Secrets are write-only

Wi-Fi passphrases (and, in draft PR #45, the PPPoE password) are never published: the state of a
password entity is always the retained `{"value":""}`, which also overwrites what an older
agent retained. A typed value is staged in memory and never echoed; an empty field means "keep
the stored one". `mode: 'password'` only masks the input on screen.

## Open decision: who may publish

Options looked at on 2026-11-16 (none implemented):

- **Broker ACLs** (`home-manager/hooks/mqtt_accounts.py`, Dynamic Security). Already as tight
  as they can be per client: only the `home-assistant` and `system-agent` roles (and the
  operator / legacy accounts) can write on `system_agent/#`. They cannot tell an HA admin from
  any other HA user: both arrive as the one `home-assistant` client. Denying that role the
  command topics closes the hole and turns the dashboard forms off.
- **An admin-only Home Assistant service** (`async_register_admin_service`) in a custom
  integration that reaches the agent over its token WebSocket (loopback, already used by
  `nivuus_vpn` in `home-manager`), with the MQTT command topics of the privileged features
  denied to the `home-assistant` role. HA then authenticates the admin; the agent trusts the
  token holder.
- **A second factor checked by the agent** (a TOTP code typed in the form, secret in the
  root-only configuration): independent of HA's permission model and of the broker accounts;
  one more field on every change.
