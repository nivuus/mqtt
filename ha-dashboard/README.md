# Server dashboard for Home Assistant

A Home Assistant **dashboard strategy** (`custom:nivuus-server`) that builds the
server dashboard from the entities this agent publishes. It replaced, on
2026-11-10, both the `nivuus-panel` custom panel (`/nivuus`) and the hand-made
"Serveur" Lovelace dashboard (`/nivuus-dashboard`).

## Why a strategy

- **Looks like Home Assistant's settings pages.** Lists are stock entities cards
  (rows, editable inputs, button rows with Lovelace confirmations, conditional
  rows), plus history graphs and markdown. No tiles, no gauges: the owner found
  them too "home automation" for a server page (2026-11-10). Custom cards:
  `table-card.js` (sortable columns Name · State · Since · Action, every click
  through HA's `hass-action`, so confirmations and more-info are native) and
  `cpu-cores-card.js` (no stock card shows 24 cores readably), and the edit
  cards below. HA's internal
  elements (`ha-data-table`, `hass-tabs-subpage`) are not used: a custom panel
  cannot load them reliably in 2026.11 (`partial-panel-resolver.getRoutes` is gone).
- **Generated, not hand-kept.** Views are built from the entity registry when
  they are opened, so a new disk, VM, Wi-Fi network, bridge or firewall zone
  shows up without anyone editing a dashboard.
- **Keyed on unique_id.** Entities are found by their `unique_id`
  (`nivuus_<feature>_<key>`, which is the agent's contract), not by `entity_id`.
  The `entity_id`s carry two generations of prefixes (`linux_system_agent_*`
  and `nivuus_*`) and can be renamed. Reading `unique_id` needs the admin-only
  `config/entity_registry/list` command, so the dashboard is admin-only.

## Layout

| Path | Role |
|---|---|
| `src/nivuus-server.js` | Entry: the dashboard and view strategies |
| `src/registry.js` | Registry fetch (cached per registry revision), unique_id index |
| `src/model/` | Pure: registry + states → model (CPU, disks, bridges, zones…) |
| `src/views/` | One file per tab; `attention.js` holds the overview checks |
| `src/cards.js` | Builders for stock card configs |
| `src/i18n/` | English source, French; other languages fall back to English labels |
| `src/table-card.js` | Settings-style sortable table |
| `src/cpu-cores-card.js` | The custom core grid |
| `src/edit/form-card.js` | Edit form bound to text/select entities (Wi-Fi networks, PPPoE) |
| `src/edit/zone-card.js` | Firewall zone editor: rules with Delete, Add form, agent's rule command |
| `src/edit/dom.js` | Shared look of the edit cards (theme variables only) |
| `src/views/rows.js` | Table rows shared by views (services, VMs) |
| `test/` | `node --test`; `fixtures/host.json` is the reference host's registry, anonymised |

The **overview** starts with "Needs attention": each check is a card with a
visibility condition (filesystem above 85 %, SMART not `PASSED`, a service not
`active`, UPS on battery, CPU above 85 °C, MCE or thermal events, guest VPN wanted
but down, pending updates). Home Assistant evaluates the conditions in the
browser, so the section follows the server live. The all-clear note uses
`not` + `or`, because Home Assistant's `not` means "not all".

**Editing.** Add / edit / delete blocks look like Home Assistant's settings
dialogs, with confirmations inline in the card. A form card keeps its values
until Save, then writes the changed fields (`text.set_value`,
`select.select_option`) in order and presses the agent's button. The zone card
publishes one JSON command per rule (`mqtt.publish` to the topic carried by the
firewall last-action sensor) and words the agent's structured answer itself.
The Wi-Fi and PPPoE answers are the agent's English free text, shown as they
are: no translation keys exist for them yet.

**Admin-only is visibility, not authorization.** Hiding the dashboard from
non-admin users does not keep them from the services it calls: the agent cannot
tell who published a command. The agent itself refuses to add a rule to a zone
it cannot prove local, or to move an uplink (the zone card words the refusal),
and password fields are write-only: they always show empty, and an empty field
keeps the stored value. See `docs/claude/command-security.md`.

**Language.** The dashboard's own words come from `src/i18n/`. Entity states,
numbers, units and relative times are formatted by Home Assistant in the user's
language and locale. Missing today: a dictionary for any language other than
English and French. Users of other languages see English titles around localised
values. State codes the agent publishes as text (`connected`, `PASSED`…) stay
untranslated, because MQTT discovery has no translation keys.

## Deploy

```bash
HA_CONFIG=/opt/nivuus/home-manager/config scripts/deploy-ha-dashboard.sh
# prints /local/nivuus-server/<commit>/nivuus-server.js
```

1. Register (or update) that URL as a dashboard resource of type *JavaScript module*.
2. Use a dashboard whose configuration is only:
   ```yaml
   strategy:
     type: custom:nivuus-server
   ```
   Make it admin-only.
3. Old commit directories under `www/nivuus-server/` can be deleted once the
   resource points elsewhere.

History graphs need the recorder. Do not exclude `sensor.linux_system_agent_*`
wholesale: CPU load and memory still carry that prefix. Exclude only the
per-core sensors if volume matters.

## Test

```bash
npm run test:dashboard
```
