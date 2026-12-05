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

One exception: the guest network's join data. Its passphrase is published, retained, on
`hostapd_manager/guest/attributes` (`{ssid,password,security,hidden}`, state on `guest/state`), as
`sensor.nivuus_guest_wifi`, because it is meant to be handed out: the wall tablets show it as a QR
code. The main network's passphrase is never published, and per-network password entities stay
write-only. When there is no network on the guest bridge, or the guest SSID is ambiguous (different
secrets, or the same SSID also served on another bridge), the entity is withdrawn and both retained
topics are cleared. Consumers must exclude `sensor.nivuus_guest_wifi` from Home Assistant's recorder
(attributes would otherwise stay in the history), and the broker ACL should limit who may read
`hostapd_manager/guest/attributes`.

## 4. Who may ask: administrators, through Home Assistant's own check

Decided on 2026-11-16. Home Assistant reaches the broker as ONE client, so on the command
topics neither the broker nor the agent can tell an administrator from any other Home
Assistant user. The three changes below, and since 2026-11-30 the host actions (service
restarts, VM power, hostapd reload, guest VPN, UPS battery test), are therefore made, from Home
Assistant, through another door:

| Change | Admin WebSocket action | MQTT command it shares its code with |
|---|---|---|
| add / remove a firewall rule | `admin.firewall_rule` | `firewalld_manager/rule/set` |
| move an interface to a zone | `admin.interface_zone` | `firewalld_manager/<iface>_zone_select/set` |
| create a Wi-Fi network | `admin.wifi_create` | `hostapd_manager/new_*/set` + `command/add_hotspot` |
| rename / re-key a Wi-Fi network | `admin.wifi_update` | `hostapd_manager/network_<n>/*/set` + `command/apply` |
| hide, isolate, move between bands | `admin.wifi_update` | none (admin action only) |
| 5 GHz channel and width | `admin.wifi_radio` | none (admin action only) |
| delete a Wi-Fi network | `admin.wifi_delete` | `hostapd_manager/network_<n>/command/delete` |
| save the PPPoE credentials | `admin.pppoe_credentials` | `pppoe_credentials/*_input/set` + `command/save_credentials` |
| restart a watched unit | `admin.restart_service` | `systemd_services/<unit>/restart` |
| start / shut down / restart a VM | `admin.vm_command` | `vm_manager/<vm>/command` |
| reload hostapd | `admin.wifi_reload` | `hostapd_manager/command/reload_hostapd` |
| switch the guest VPN | `admin.guest_vpn` | `guest_vpn/switch/set` |
| start the UPS battery test | `admin.ups_battery_test` | `ups_monitor/command/battery_test` |

- **One implementation.** Each action (`src/features/admin/adminWebSocketHandlers.ts`) calls the
  public method of the running feature that the MQTT handler calls: `FirewallManager.changeRule`
  / `changeInterfaceZone` (decided in `firewallChanges.ts`), `HostapdManager.createNetwork` /
  `updateNetwork` / `deleteNetwork`, `PppoeCredentials.changeCredentials`, and for the host
  actions (`adminHostHandlers.ts`) `SystemdServices.restart`, `VmManager.runCommand`,
  `HostapdManager.reload`, `GuestVpn.switchTo`, `UpsMonitor.startBatteryTest`. Never add a check to
  one channel only: put it in that method. `src/features/admin/__tests__/` sends the same
  request through both channels and compares the outcomes.
- **Structured answers.** An action answers `{ ok: true, ... }` or
  `{ ok: false, failed: <code>, detail?, interface? }` and throws nothing for a refusal; the
  codes are listed in `firewallRules.ts`, `wifiChanges.ts` and `PppoeCredentials.ts`. A feature
  the agent does not run answers `failed: 'unavailable'`. No answer carries a passphrase.
- **Who holds the other end.** The `nivuus_wizard` integration (`nivuus/home-manager`,
  `stack/config/custom_components/nivuus_wizard/`) registers one admin-only Home Assistant action
  per change; the dashboard's edit cards call those actions. The token is Home Assistant's; the
  agent trusts its holder, as it trusts the `vpn` feature's.
- **The broker closes the first door to Home Assistant.** Its `home-assistant` role is denied
  publishing on the command topics of the table (`ADMIN_COMMAND_TOPICS` in
  `home-manager/hooks/mqtt_accounts.py`; commands for an existing accounts file in
  `home-manager/docs/claude/mqtt-admin-commands.md`). The agent still subscribes to them: its
  own account and the operator's may publish them, and the checks of sections 1 to 3 still
  apply there. **A command topic added for one of these changes must be added to that list.**
- **The wizard's own actions obey the same firewall rule**: `firewall.add_port`,
  `firewall.add_forward` and `network.set_interface_zone` go through `firewallChanges.ts`.
  `pppoe.set_credentials` (wizard) still has its own keyfile writer.

### Left on MQTT on purpose

| Entity | Topic under `system_agent/<id>/` | Why it stays |
|---|---|---|
| `update` entity | `apt_updates/apt/command` (`INSTALL`) | Home Assistant registers `update.install` (and `update.skip`) **admin-only**, and `mqtt.publish` too (HA 2026.11, `components/update/services.py`, `components/mqtt/services.py`): no non-administrator can make Home Assistant publish this command. Denying the topic would break the native update card for administrators. Pinned by `home-manager/tests/ha/test_admin_contract.py`. |
| `update` entity per container | `docker_updates/<service>/command` (`INSTALL`) | same |
| button | `pppoe_credentials/command/test_connection` | reads whether the link is active; changes nothing |

The MQTT buttons and the guest VPN switch of the host actions are **no longer declared**
(owner's decision, 2026-11-30): once the broker denies their topics to Home Assistant they would
do nothing, without an error. `src/homeassistant/discovery/retiredEntities.ts` empties their
retained configs at every connection, whichever feature declared them (the UPS feature is off in
production, its button still retained). The guest VPN choice is read from the read-only
`binary_sensor` `guest_vpn_enabled` (same state topic as the former switch). The MQTT commands
themselves stay, for the agent's and the operator's accounts.

No household delegation (owner's decision, 2026-11-30): VM start and the guest VPN stay
admin-only, with no helper or automation that would let other accounts trigger them.

Once the broker denials are in place, the `text`, `select` and `button` entities of the three
forms still exist in Home Assistant and do nothing when used from it (the broker drops the
publish without an error). Whether the agent should stop declaring them is the owner's call.

## History: the options looked at on 2026-11-16

The second one below was chosen.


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
