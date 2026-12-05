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
| `src/edit/form-card.js` | Edit form bound to text/select entities, or to choices read from a sensor attribute (Wi-Fi networks and 5 GHz radio, PPPoE) |
| `src/edit/zone-card.js` | Firewall zone editor: rules with Delete, Add form, agent's rule command |
| `src/edit/devices-card.js` | The devices of one network (Network page), with Fix / Edit / Release on each line where fixed addresses exist |
| `src/edit/reservations.js` | Pure: device rows merged with the agent's fixed addresses, payloads, worded refusals |
| `src/count-row.js` | Entities-card row counting, live, the entities in a state (pending updates on the overview) |
| `src/edit/dom.js` | Shared look of the edit cards (theme variables only) |
| `src/views/rows.js` | Table rows shared by views (services, VMs) |
| `test/` | `node --test`; `fixtures/host.json` is the reference host's registry, anonymised; `features.test.js` checks against `fixtures/features-baseline.json` that no entity or action the dashboard offered is lost |

The **overview** starts with "Needs attention": each check is a card with a
visibility condition (filesystem above 85 %, SMART not `PASSED`, a service not
`active`, UPS on battery, CPU above 85 °C, MCE or thermal events, guest VPN wanted
but down). Home Assistant evaluates the conditions in the
browser, so the section follows the server live. The all-clear note uses
`not` + `or`, because Home Assistant's `not` means "not all".

**Each thing in one place (2026-12-05).** The owner asked for the simplest page
that loses no feature, so nothing is shown twice: services and VMs live on their
tab (a failing one shows under "Needs attention"), updates are one counted line on
the overview and one table on Maintenance (up-to-date rows folded), a graph's
legend gives the current values so the lists below it hold only the rest, and
what is edited is edited where it is read: a Wi-Fi network's line opens into its
form, a firewall zone's line into its editor (the firewall is part of the Network tab, and a network's zone is chosen in its row), a device's line into its fixed
address. `test/features.test.js` keeps that promise: an entity or an action the
dashboard offered before must still be reachable. Entities that are only noise in
some states (networks nobody is on, the Windows disk while the VM is off, the
split-lock history before the first one) hide behind live visibility conditions,
never behind a value frozen when the view was generated.

**Markdown templates are strict.** The markdown card renders its template with
`strict: true`: one missing attribute and the whole card is blank. The security
details used to be such a template and showed nothing; they are now the rows'
`secondary_info` (any attribute, natively). Prefer stock rows to templates.

**Editing.** Add / edit / delete blocks look like Home Assistant's settings
dialogs, with confirmations inline in the card. A form card keeps its values
until Save, then calls one action with what changed; the zone card calls one
action per rule. Both word the agent's structured answer themselves.

**Changes are admin-only actions, not MQTT.** The edit cards (`src/edit/`) save
through the actions of the `nivuus_wizard` integration (`nivuus/home-manager`):
firewall rules, interface zones, Wi-Fi networks, PPPoE credentials. Home
Assistant refuses them to a user who is not an administrator, and the broker no
longer lets Home Assistant publish the agent's command topics for those changes,
so hiding the dashboard is no longer what protects them. The cards read the
agent's `text` and `select` entities for current values and options and never
write them; a user who is not an administrator sees the forms disabled, with the
reason. The integration must be installed and set up, or the cards say it is
missing. Refusals and outcomes are worded from `src/i18n/*-admin.js`; the
service restarts, VM, update and UPS buttons still go through MQTT entities
(`docs/claude/command-security.md`, section 4).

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
