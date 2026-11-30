// The buttons and the switch that act on the host (service restarts, VM power, hostapd
// reload, UPS battery test, guest VPN) are MQTT entities: any Home Assistant user can
// press them, and the broker cannot tell an administrator from anyone else. The dashboard
// reaches the host through the admin-only actions of nivuus_wizard instead.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildModel } from '../src/model/index.js';
import { selectAgentEntries } from '../src/registry.js';
import { makeTranslator } from '../src/i18n/index.js';
import { VIEWS, buildView } from '../src/views/index.js';

const host = JSON.parse(readFileSync(new URL('./fixtures/host.json', import.meta.url)));
const entries = selectAgentEntries(host.entries);
const HOST_ACTIONS = ['control_vm', 'reload_wifi', 'restart_service', 'set_guest_vpn', 'test_ups_battery'];

const ctx = (hass = {}) => ({
  m: buildModel(entries, host.states),
  t: makeTranslator('en'),
  nav: (path) => ({ action: 'navigate', navigation_path: `/server/${path}` }),
  hass,
  agentFound: true,
});

function* walk(node) {
  yield node;
  if (node && typeof node === 'object') for (const v of Object.values(node)) yield* walk(v);
}

const allNodes = (c) => VIEWS.flatMap(({ key }) => [...walk(buildView(key, c))]);
const calls = (nodes) => nodes.map((n) => n?.tap_action).filter((a) => a?.perform_action?.startsWith('nivuus_wizard.'));

test('no tap presses a button that acts on the host', () => {
  const hostActing = /restart|vm_.+_(start|stop)|reload_hostapd|battery_test|guest_vpn_switch/;
  for (const node of allNodes(ctx())) {
    const target = node?.tap_action?.target?.entity_id ?? '';
    assert.doesNotMatch(target, hostActing, `a tap reaches ${target}`);
  }
});

test('the guest VPN switch is shown, never offered as a toggle', () => {
  // Rows only: a visibility condition names the switch too.
  const rows = allNodes(ctx()).filter((n) => typeof n?.entity === 'string' && n.entity.startsWith('switch.') && !n.condition);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.equal(r.type, 'simple-entity', `${r.entity} renders a toggle`);
    // Its more-info dialog holds the toggle.
    assert.deepEqual(r.tap_action, { action: 'none' }, `${r.entity} opens its more-info dialog`);
  }
});

test('the guest VPN can be turned on before any choice was saved (switch unknown)', () => {
  const on = allNodes(ctx()).filter((n) => n?.type === 'conditional'
    && n.row?.tap_action?.perform_action === 'nivuus_wizard.set_guest_vpn' && n.row.tap_action.data.enabled === true);
  assert.equal(on.length, 1);
  assert.deepEqual(on[0].conditions.map(({ condition, state, state_not }) => ({ condition, state, state_not })),
    [{ condition: 'state', state: undefined, state_not: 'on' }]);
});

test('the host actions go through the admin-only actions, and interrupting ones ask first', () => {
  const found = calls(allNodes(ctx()));
  assert.deepEqual([...new Set(found.map((a) => a.perform_action))].sort(), HOST_ACTIONS.map((s) => `nivuus_wizard.${s}`));
  for (const a of found) {
    const harmless = (a.perform_action === 'nivuus_wizard.control_vm' && a.data.command === 'start')
      || (a.perform_action === 'nivuus_wizard.set_guest_vpn' && a.data.enabled === true);
    if (!harmless) assert.ok(a.confirmation?.text, `${a.perform_action} ${JSON.stringify(a.data)} asks nothing`);
  }
  const restarts = found.filter((a) => a.perform_action === 'nivuus_wizard.restart_service').map((a) => a.data.service);
  // Each unit by the id its topics use, which the agent resolves against what it watches.
  for (const id of ['docker', 'firewalld', 'hostapd', 'networkmanager']) assert.ok(restarts.includes(id), `no restart of ${id}`);
  const vms = found.filter((a) => a.perform_action === 'nivuus_wizard.control_vm').map((a) => `${a.data.vm}:${a.data.command}`);
  assert.ok(vms.includes('windows:start') || vms.includes('Windows:start'), vms.join());
});

test('an action the loaded integration does not offer is not shown', () => {
  const older = { services: { nivuus_wizard: { add_firewall_rule: {} } } };
  assert.deepEqual(calls(allNodes(ctx(older))), []);
  const current = { services: { nivuus_wizard: Object.fromEntries(HOST_ACTIONS.map((s) => [s, {}])) } };
  assert.ok(calls(allNodes(ctx(current))).length > 0);
});
