// What the dashboard lets a person see and do, as sets: every entity a view
// shows and every action it can call. Used by features.test.js to prove that a
// change of layout loses nothing.

import { readFileSync } from 'node:fs';
import { buildModel } from '../src/model/index.js';
import { selectAgentEntries } from '../src/registry.js';
import { makeTranslator } from '../src/i18n/index.js';
import { VIEWS, buildView } from '../src/views/index.js';

const host = JSON.parse(readFileSync(new URL('./fixtures/host.json', import.meta.url)));
const known = new Set([...host.entries.map((e) => e.entity_id), 'sensor.backup_state']);

// Custom cards that call actions themselves, and the actions each one calls.
const CARD_ACTIONS = {
  'custom:nivuus-zone-card': ['add_firewall_rule', 'remove_firewall_rule'],
  'custom:nivuus-reservations-card': ['reserve_address', 'release_address'],
  'custom:nivuus-devices-card': ['reserve_address', 'release_address'],
};

// An entity named only in a condition decides what shows; it is not itself shown.
const CONDITIONS = new Set(['conditions', 'visibility', 'when', 'fold']);

function* walk(node) {
  yield node;
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) if (!CONDITIONS.has(k)) yield* walk(v);
  }
}

export function features() {
  const entries = selectAgentEntries(host.entries);
  const ctx = {
    m: buildModel(entries, host.states), t: makeTranslator('fr'), hass: {
      entities: { 'sensor.backup_state': { entity_id: 'sensor.backup_state', platform: 'backup' } },
    }, nav: (p) => ({ action: 'navigate', navigation_path: `/server/${p}` }), agentFound: true,
  };
  const entities = new Set();
  const actions = new Set();
  for (const { key } of VIEWS) {
    for (const node of walk(buildView(key, ctx))) {
      if (typeof node === 'string' && known.has(node)) entities.add(node);
      if (!node || typeof node !== 'object') continue;
      if (typeof node.perform_action === 'string') {
        const service = node.data?.service ? `${node.perform_action}:${node.data.service}` : node.perform_action;
        actions.add(node.data?.command ? `${service}:${node.data.command}` : service);
      }
      if (node.type === 'custom:nivuus-form-card') {
        for (const a of [node.submit, node.remove]) if (a?.service) actions.add(`nivuus_wizard.${a.service}`);
        for (const f of node.fields) if (f.service) actions.add(`nivuus_wizard.${f.service.name}`);
        for (const x of node.extra ?? []) actions.add(`button.press:${x.entity}`);
      }
      for (const a of CARD_ACTIONS[node.type] ?? []) actions.add(`nivuus_wizard.${a}`);
    }
  }
  return { entities: [...entities].sort(), actions: [...actions].sort() };
}
