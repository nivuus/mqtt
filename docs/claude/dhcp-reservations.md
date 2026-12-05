# DHCP reservations

The agent owns `/etc/dnsmasq-dhcp-hosts.d` (created root:root 0755 by `debian/postinst.sh` only when
absent; an existing one is never chmod'ed) and keeps one file per reserved MAC in it
(`src/features/network/dhcpHostsFile.ts`, `dhcpReservations.ts`). dnsmasq reads it through
`dhcp-hostsdir=`. The agent **never edits `domain.conf`**: when `hostsdir_configured` is false in the
sensor's attributes, the line is the host owner's to add, and a bridge whose dnsmasq started before it
shows in `stale_bridges` until it is restarted.

- Feature `dhcp_reservations` (`DhcpReservationsFeature.ts`; not `DhcpReservations.ts`, which would
  differ from the store's `dhcpReservations.ts` only in casing and fail `tsc` on case-insensitive
  file systems). Sensor unique_id `<device id>_dhcp_reservations_list`; state = number of
  reservations, attributes = the store's snapshot, published at start, every
  `update_interval_seconds` and after each successful change. A failed read is logged and publishes
  nothing.
- Changes only through the token WebSocket: `admin.dhcp_reserve` (`mac`, `ip`, `label?`) and
  `admin.dhcp_release` (`mac`), answering `{ ok, mac, ip, label, moves_at_renewal, signalled,
  not_running }` or `{ ok: false, failed, detail }`. No MQTT command topic: Home Assistant is one
  broker client for all its users.

## Files of the directory

A file is the agent's only when it parses (`# <label>` then `<mac>,<ip>`) **and** bears its MAC's
name (`ownedReservation` in `dhcpHostsFile.ts`, shared by the store and the migration). Every other
file is foreign: listed in the snapshot's `foreign`, never written or removed. A file named after
another MAC than the one it holds is foreign too, so neither MAC's change can overwrite it. The
MACs and addresses a foreign file names are read best effort (`hostEntriesOf`) and block a
reservation, since dnsmasq applies them as well.

## Signals

dnsmasq reads a new file at once but keeps a replaced or removed one until SIGHUP: a change or a
release HUPs every running instance, a new reservation none. **SIGHUP only**, never a restart. A
pid is signalled only when `/proc/<pid>/cmdline` is dnsmasq started with that very
`--pid-file=/run/nm-dnsmasq-<bridge>.pid` (`dhcpHostDeps.ts`): a stale pid file may name another
process.

## Refusals (`failed`, in check order)

`invalid` (detail = field), `legacy` (the MAC has a `dhcp-host=` line in `domain.conf`), `write`
(detail = a foreign file at the MAC's name, or the write error), `address-taken` (detail = a
foreign file naming the MAC), `not-connected`, `guest-network`, `bridge-down` (an existing
reservation of a device not connected whose address is on no bridge that is up, while a LAN bridge
has no address — the VM's off; detail = the bridges down; release still works), `wrong-network`,
`reserved-address`, `address-taken` (another MAC's file or legacy line; detail = the foreign file
when one gives it), `address-leased`, `pending-restart` (the old or new address's bridge runs a
dnsmasq started before `domain.conf` last changed). Release answers `invalid`, `legacy`,
`unknown-reservation`, `pending-restart` or `write`. Home Assistant maps each code in
`nivuus_wizard` (home-manager), the card in `ha-dashboard/src/edit/reservations-card.js`.

## Migration

`mqtt-system-agent migrate-dhcp-hosts [--dry-run] [--label <mac>=<text>]...`
(`src/cli/migrateDhcpHosts.ts`, configless): options, refusals, backup in `/var/backups/nivuus`
and rollback in [`docs/CLI.md`](../CLI.md). It refuses to run unless `domain.conf` names the hosts
directory in `dhcp-hostsdir=`, and a rollback restores `domain.conf`'s times so no bridge reads as
stale.
