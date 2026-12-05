# Wi-Fi settings beyond SSID and security (2026-12-05)

What `admin.wifi_update` and `admin.wifi_radio` change, and what each costs the clients.

## Per network: hidden, isolated, bands

`admin.wifi_update` takes, besides `new_ssid`, `password` and `security`:

| Field | hostapd key | Applied by |
|---|---|---|
| `hidden` (boolean) | `ignore_broadcast_ssid` | reload (SIGHUP) |
| `isolated` (boolean) | `ap_isolate` | reload (SIGHUP) |
| `bands` (`["2.4"]`, `["5"]` or both) | one `bss=` section per radio file | restart |

- A reload is enough for the two flags. This was checked in hostapd 2.10's source:
  `hostapd_reload_bss` → `ieee802_11_set_beacon` hands `hide_ssid` and `isolate` to the driver
  (`src/ap/beacon.c`, `driver_nl80211.c`). It was not yet observed on the server.
- `ap_isolate` only separates clients **of the same radio**. On the guest bridge the host also
  isolates every port (`/usr/local/sbin/nivuus-wifi-post`, installer), so guests on different
  bands never reach each other, whatever this flag says.
- A network is put on a radio by copying its section from the other radio: policy, security
  and flags. `bss`, `bssid`, `interface`, `driver` and `no_probe_resp_if_seen_on` are never
  copied; hostapd picks the BSSID. `no_probe_resp_if_seen_on` (band steering, on the 2.4 GHz
  sections only) names the other radio's BSS: when that BSS is removed, the line goes too,
  and putting the network back on both bands does **not** restore it (steering lost until
  the line is written by hand).
- `nivuus-wifi-post` (installer) skips a network on one band only for its 802.11k neighbor
  reports (`len(group) < 2`), and isolates every port of the guest bridge, new ones included.
- A radio's main network (its first section) never leaves its radio.
- The band of a file comes from its `hw_mode` (`a` = 5 GHz), never from the file name.
- The whole change is planned on every file before any is written (`networkUpdate.ts`).
  A file counts as changed when hostapd would read the network differently, not when a
  line moved.
- Published read-only: each network's status sensor has the attributes
  `{hidden, isolated, bands, main}`. Home Assistant may not publish on the `/set` topics
  (`home-manager` `hooks/mqtt_accounts.py`), so the dashboard reads these attributes and
  writes through the admin action only.

## The 5 GHz radio: channel and width

`admin.wifi_radio {band: "5", channel, width}` (`radioChange.ts`):

- The 2.4 GHz radio is refused (`band-locked`). It stays on channel 6 at 20 MHz, clear of
  Zigbee and Thread (see "RF coexistence" in `CLAUDE.md`).
- The offered channels and widths are read from `iw phy <phy> channels`, never from a table.
  A channel marked "No IR" without radar detection (169, 173 in FR) is never offered.
  160 MHz is offered only when `vht_capab` lists `[VHT160]` or `[VHT160-80PLUS80]`.
- The lines written are `channel`, `vht_oper_chwidth` (0, 1 or 2), `vht_oper_centr_freq_seg0_idx`
  (the block's centre, or the channel itself at 20 MHz, as hostapd's
  `hw_features_common.c` requires), and the `[HT40+]`/`[HT40-]` side in `ht_capab`. The side
  comes from the channel's own 40 MHz pair (36+40, 44+48...), at every width: hostapd only
  accepts pairs starting on 36, 44, 52... (`allowed_ht40_channel_pair`); a test writes every
  offered option and checks its pair against that list. 36 at 80 MHz writes back the server
  file unchanged.
- One hostapd process runs both radios, so a bad 5 GHz file takes the 2.4 GHz network down
  too. The change counts only once `iw dev <iface> info` shows the requested channel and
  width, and, when the block holds radar channels, once `iw` lists **each of them** as
  `DFS state: available` (at 160 MHz on 36 they are 52-64; 36 itself has no DFS state). The
  wait is 30 s plus the radar listen (60 s here). Otherwise, or on any error after the first
  write, the previous file is written back and hostapd restarted on it; the answer says
  `rolledBack`.
- Published: the `radio_5ghz` sensor. Its state is the live channel; its attributes are
  `width`, `setting`, `configured`, `options` and `radar` (as `"<channel>/<width>"`), and
  `radar_listen_s`.

## Not verified on the server

None of these paths has run against the real radios yet. Each one cuts the Wi-Fi in the
home: hidden and isolated for ~25 s (reload), bands for ~15 s (restart), and the radio for
15 s, or 75 s on a radar channel.
