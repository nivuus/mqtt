import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rowsOf, deviceRows, suggestedLabel, outcomeText, failureText, reservePayload, foreignText, lockNotice } from '../src/edit/reservations.js';
import { makeTranslator } from '../src/i18n/index.js';
import { DOMAIN, agentFailure } from '../src/edit/admin-service.js';
import { buildModel } from '../src/model/index.js';
import { selectAgentEntries } from '../src/registry.js';
import { buildView } from '../src/views/index.js';

const state = (attributes, value = '0') => ({ state: value, attributes });
const config = { reservations: 'sensor.res', devices: ['sensor.local', 'sensor.internal'] };

function hassOf(reservations, local = [], internal = []) {
  return { states: {
    'sensor.res': state({ hostsdir_configured: true, legacy: [], stale_bridges: [], foreign: [], ...reservations }),
    'sensor.local': state({ devices: local }),
    'sensor.internal': state({ devices: internal }),
  } };
}
const device = (mac, ip, hostname = 'Unknown', vendor = 'Unknown') => ({ mac, ip, hostname, vendor });

test('rowsOf sorts by address, numerically, and names a row by label, hostname, vendor, then MAC', () => {
  const hass = hassOf({ reservations: [
    { mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.117', label: 'Printer', bridge: 'localBridge' },
    { mac: 'aa:aa:aa:aa:aa:02', ip: '192.168.3.24', label: '', bridge: 'localBridge' },
    { mac: 'aa:aa:aa:aa:aa:03', ip: '192.168.3.30', label: null, bridge: null },
    { mac: 'aa:aa:aa:aa:aa:04', ip: '192.168.3.31', label: '', bridge: null },
  ] }, [
    device('AA:AA:AA:AA:AA:01', '192.168.3.117', 'host-one'),
    device('aa:aa:aa:aa:aa:02', '192.168.3.24', 'host-two'),
    device('aa:aa:aa:aa:aa:03', '192.168.3.30', 'Unknown', 'Acme'),
  ]);
  const rows = rowsOf(hass, config);
  assert.deepEqual(rows.map((r) => r.ip), ['192.168.3.24', '192.168.3.30', '192.168.3.31', '192.168.3.117']);
  assert.deepEqual(rows.map((r) => r.shown), ['host-two', 'Acme', 'aa:aa:aa:aa:aa:04', 'Printer']);
  assert.ok(rows.every((r) => r.state === 'active'));
});

test('rowsOf keeps a label in any script as it is', () => {
  const label = 'طابعة 🖨 プリンター';
  const hass = hassOf({ reservations: [{ mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.5', label, bridge: 'localBridge' }] });
  assert.equal(rowsOf(hass, config)[0].shown, label);
});

test('rowsOf marks legacy entries and rows of a bridge that awaits a restart', () => {
  const hass = hassOf({
    reservations: [
      { mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10', label: 'Pending', bridge: 'internalBridge' },
      { mac: 'aa:aa:aa:aa:aa:02', ip: '192.168.3.11', label: 'Fine', bridge: 'localBridge' },
    ],
    legacy: [{ mac: 'aa:aa:aa:aa:aa:03', ip: '192.168.3.12', bridge: 'localBridge' }],
    stale_bridges: ['internalBridge'],
  });
  const byMac = Object.fromEntries(rowsOf(hass, config).map((r) => [r.mac, r.state]));
  assert.deepEqual(byMac, { 'aa:aa:aa:aa:aa:01': 'pending', 'aa:aa:aa:aa:aa:02': 'active', 'aa:aa:aa:aa:aa:03': 'legacy' });
});

test('rowsOf of a missing sensor is empty', () => {
  assert.deepEqual(rowsOf({ states: {} }, config), []);
});

const card = (extra = {}) => ({ reservations: 'sensor.res', devices: 'sensor.local', bridge: 'localBridge', ...extra });

test('deviceRows lists every device of the bridge, marks its fixed address, and keeps away devices that have one', () => {
  const hass = hassOf({ reservations: [
    { mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10', label: 'Printer', bridge: 'localBridge' },
    { mac: 'aa:aa:aa:aa:aa:02', ip: '192.168.3.20', label: '', bridge: 'localBridge' },
    { mac: 'aa:aa:aa:aa:aa:03', ip: '192.168.3.30', label: 'Lab', bridge: 'internalBridge' },
  ] }, [
    device('AA:AA:AA:AA:AA:01', '192.168.3.10', 'printer-host', 'Acme'),
    device('aa:aa:aa:aa:aa:09', '192.168.3.99', 'laptop'),
    device('aa:aa:aa:aa:aa:08', '192.168.3.9'),
  ]);
  const rows = deviceRows(hass, card());
  assert.deepEqual(rows.map((r) => [r.ip, r.shown, r.connected, r.fixed?.ip ?? null]), [
    ['192.168.3.9', 'aa:aa:aa:aa:aa:08', true, null],
    ['192.168.3.10', 'Printer', true, '192.168.3.10'],
    ['192.168.3.20', 'aa:aa:aa:aa:aa:02', false, '192.168.3.20'],
    ['192.168.3.99', 'laptop', true, null],
  ]);
});

test('deviceRows places a reservation without bridge where its device is seen, else on the orphans card', () => {
  const hass = hassOf({ reservations: [
    { mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10', label: 'Seen', bridge: null },
    { mac: 'aa:aa:aa:aa:aa:02', ip: '192.168.3.20', label: 'Nowhere', bridge: null },
  ] }, [], [device('aa:aa:aa:aa:aa:01', '192.168.3.10')]);
  const internal = card({ devices: 'sensor.internal', bridge: 'internalBridge' });
  assert.deepEqual(deviceRows(hass, internal).map((r) => r.shown), ['Seen']);
  assert.deepEqual(deviceRows(hass, card()).map((r) => r.shown), []);
  assert.deepEqual(deviceRows(hass, card({ orphans: ['sensor.internal'] })).map((r) => r.shown), ['Nowhere']);
});

test('deviceRows of a card without reservations (the guest network) marks nothing fixed', () => {
  const hass = hassOf({ reservations: [{ mac: 'aa:aa:aa:aa:aa:01', ip: '10.0.0.5', label: 'x', bridge: null }] },
    [device('aa:aa:aa:aa:aa:01', '10.0.0.5', 'guest')]);
  const rows = deviceRows(hass, { devices: 'sensor.local', bridge: 'publicBridge' });
  assert.deepEqual(rows.map((r) => [r.shown, r.fixed]), [['guest', null]]);
});

test('suggestedLabel prefers the label, then the hostname, then the vendor', () => {
  assert.equal(suggestedLabel({ label: '', hostname: 'host', vendor: 'Acme' }), 'host');
  assert.equal(suggestedLabel({ label: 'プリンター', hostname: 'host', vendor: '' }), 'プリンター');
  assert.equal(suggestedLabel({ label: '', hostname: '', vendor: '' }), '');
});

test('outcomeText says when the device takes its address, in the user language', () => {
  const result = { ok: true, mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10', label: 'Printer', moves_at_renewal: true };
  assert.equal(outcomeText(makeTranslator('en'), result), 'Printer takes 192.168.3.10 at its next renewal.');
  assert.equal(outcomeText(makeTranslator('fr'), result), 'Printer prendra 192.168.3.10 à son prochain renouvellement.');
  assert.equal(outcomeText(makeTranslator('en'), { ...result, moves_at_renewal: false }), '');
});

test('every refusal the agent can send is worded in both languages', () => {
  const codes = ['not-connected', 'guest-network', 'wrong-network', 'reserved-address', 'address-taken',
    'address-leased', 'legacy', 'pending-restart', 'unknown-reservation', 'bridge-down'];
  for (const language of ['en', 'fr']) {
    const t = makeTranslator(language);
    for (const failed of codes) {
      const text = failureText(t, { failed, detail: '' });
      assert.ok(!text.includes('admin.dhcp.'), `${language}: ${failed} has no wording`);
    }
  }
  assert.match(failureText(makeTranslator('en'), { failed: 'invalid', detail: 'ip' }), /address/);
  assert.equal(failureText(makeTranslator('fr'), { failed: 'bridge-down', detail: 'internalBridge' }),
    'Refusé, rien n’a été modifié : ce réseau est arrêté.');
});

test('a bridge-down error from Home Assistant reads as that refusal', () => {
  const err = { translation_domain: DOMAIN, translation_key: 'failed_bridge_down', translation_placeholders: { detail: 'internalBridge' } };
  assert.deepEqual(agentFailure(err), { failed: 'bridge-down', detail: 'internalBridge' });
  assert.equal(failureText(makeTranslator('en'), agentFailure(err)), 'Refused, nothing was changed: this network is down.');
});

test('a write failure is worded for any change, not only Wi-Fi', () => {
  for (const language of ['en', 'fr']) {
    const text = failureText(makeTranslator(language), { failed: 'write', detail: 'EIO' });
    assert.doesNotMatch(text, /Wi-Fi/);
    assert.match(text, /EIO$/);
  }
});

test('reservePayload trims the label and leaves out an empty one', () => {
  assert.deepEqual(reservePayload({ mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10', label: '  طابعة  ' }),
    { mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10', label: 'طابعة' });
  assert.deepEqual(reservePayload({ mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10', label: '   ' }),
    { mac: 'aa:aa:aa:aa:aa:01', ip: '192.168.3.10' });
});

test('foreignText lists the files the agent does not manage, or says nothing', () => {
  const hass = hassOf({ foreign: ['notes.conf', 'printer.conf'] });
  assert.equal(foreignText(makeTranslator('en'), hass, config), 'Files not managed here: notes.conf, printer.conf');
  assert.equal(foreignText(makeTranslator('fr'), hass, config), 'Fichiers non gérés ici : notes.conf, printer.conf');
  assert.equal(foreignText(makeTranslator('en'), hassOf({}), config), '');
});

test('lockNotice says why the card cannot change anything', () => {
  const t = makeTranslator('en');
  const admin = { user: { is_admin: true }, services: { nivuus_wizard: { reserve_address: {} } } };
  assert.equal(lockNotice(t, { ...admin, user: { is_admin: false } }), t('admin.adminOnly'));
  assert.equal(lockNotice(t, { ...admin, services: {} }), t('admin.noIntegration'));
  assert.equal(lockNotice(t, admin), '');
});

const host = JSON.parse(readFileSync(new URL('./fixtures/host.json', import.meta.url)));

test('the network view gives each bridge a devices card; only the home and internal ones can fix addresses', () => {
  const entries = [...selectAgentEntries(host.entries),
    { platform: 'mqtt', entity_id: 'sensor.dhcp_res', unique_id: 'nivuus_dhcp_reservations_list' }];
  const m = buildModel(entries, host.states);
  const v = buildView('network', { m, t: makeTranslator('en'), nav: () => ({}), hass: { entities: {} }, agentFound: true });
  const cards = v.sections.flatMap((s) => s.cards).filter((c) => c.type === 'custom:nivuus-devices-card');
  assert.deepEqual(cards.map((c) => c.bridge).sort(), m.bridges.map((b) => b.name).sort());
  const fixable = cards.filter((c) => c.reservations).map((c) => c.bridge).sort();
  assert.deepEqual(fixable, ['internalBridge', 'localBridge']);
  assert.ok(cards.every((c) => !c.reservations || c.reservations === 'sensor.dhcp_res'));
  assert.deepEqual(cards.filter((c) => c.orphans).map((c) => c.orphans), [[m.bridges.find((b) => b.name === 'internalBridge').devices]]);
  // The guest card hides while nobody is on it; the others keep listing their fixed addresses.
  assert.ok(cards.find((c) => c.bridge === 'publicBridge').visibility);
  assert.ok(!cards.find((c) => c.bridge === 'internalBridge').visibility);
});

test('no reservations sensor, no fixed addresses', () => {
  const m = buildModel(selectAgentEntries(host.entries), host.states);
  const v = buildView('network', { m, t: makeTranslator('en'), nav: () => ({}), hass: { entities: {} }, agentFound: true });
  const cards = v.sections.flatMap((s) => s.cards).filter((c) => c.type === 'custom:nivuus-devices-card');
  assert.ok(cards.length > 0 && cards.every((c) => !c.reservations));
});
