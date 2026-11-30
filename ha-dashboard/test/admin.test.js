import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOMAIN, actionData, agentFailure, callAdmin, errorText, failureText, isAdmin, plannedCalls, ruleData,
} from '../src/edit/admin-service.js';
import { doneKey } from '../src/edit/form-card.js';
import { dictionaryFor, makeTranslator } from '../src/i18n/index.js';

const admin = { user: { is_admin: true }, services: { [DOMAIN]: {} } };
const guest = { user: { is_admin: false }, services: { [DOMAIN]: {} } };
const refusal = (key, placeholders = {}) => ({
  code: 'service_validation_error', message: 'Validation error: english words', translation_domain: DOMAIN,
  translation_key: key, translation_placeholders: placeholders,
});

test('an action is one call_service on the integration, asking for the agent\'s answer', async () => {
  const sent = [];
  const hass = { callWS: async (msg) => { sent.push(msg); return { context: {}, response: { ok: true, zone: 'home' } }; } };
  assert.deepEqual(await callAdmin(hass, 'add_firewall_rule', { zone: 'home' }), { ok: true, zone: 'home' });
  assert.deepEqual(sent, [{ type: 'call_service', domain: 'nivuus_wizard', service: 'add_firewall_rule',
    service_data: { zone: 'home' }, return_response: true }]);
});

test('no edit card publishes to the broker or presses the agent\'s form buttons', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['zone-card.js', 'admin-service.js']) {
    const source = await readFile(new URL(`../src/edit/${file}`, import.meta.url), 'utf8');
    assert.ok(!/callService\(/.test(source), `${file} calls a Home Assistant service directly`);
  }
});

test('a zone rule becomes the fields of the firewall actions', () => {
  assert.deepEqual(ruleData({ kind: 'service', service: 'ssh' }), { kind: 'service', service: 'ssh' });
  assert.deepEqual(ruleData({ kind: 'port', port: '3478', protocol: 'udp' }), { kind: 'port', port: '3478', protocol: 'udp' });
  assert.deepEqual(ruleData({ kind: 'forward', port: '80', protocol: 'tcp', toaddr: '192.0.2.10', toport: '8080' }),
    { kind: 'forward', port: '80', protocol: 'tcp', to_address: '192.0.2.10', to_port: '8080' });
});

test('only an explicit "not an administrator" disables a form', () => {
  assert.equal(isAdmin(admin), true);
  assert.equal(isAdmin(guest), false);
  assert.equal(isAdmin({}), true);
});

const stateOf = (entity) => ({ 'text.name': 'guests', 'text.user': 'stored-user' }[entity] ?? '');

test('editing a network sends only what changed, naming the network by its current SSID', () => {
  const config = {
    mode: 'edit',
    fields: [
      { entity: 'text.name', key: 'new_ssid' },
      { entity: 'text.password', key: 'password', omitEmpty: true },
      { entity: 'select.security', key: 'security' },
    ],
    submit: { service: 'update_wifi_network', dataFrom: { ssid: 'text.name' } },
  };
  const values = { 'text.name': 'visitors', 'text.password': '', 'select.security': 'WPA2-PSK' };
  assert.deepEqual(plannedCalls(config, values, new Set(['text.name']), stateOf),
    [{ service: 'update_wifi_network', data: { ssid: 'guests', new_ssid: 'visitors' } }]);
  // A passphrase in any script goes as typed; one typed then emptied is not sent.
  assert.deepEqual(plannedCalls(config, { ...values, 'text.password': ' pässwörd 密码 ' }, new Set(['text.password']), stateOf),
    [{ service: 'update_wifi_network', data: { ssid: 'guests', password: ' pässwörd 密码 ' } }]);
  assert.deepEqual(plannedCalls(config, values, new Set(['text.password', 'select.security']), stateOf),
    [{ service: 'update_wifi_network', data: { ssid: 'guests', security: 'WPA2-PSK' } }]);
});

test('adding a network sends every field, minus the empty optional ones', () => {
  const config = {
    mode: 'add',
    fields: [
      { entity: 'text.ssid', key: 'ssid' },
      { entity: 'text.password', key: 'password', omitEmpty: true },
      { entity: 'select.security', key: 'security' },
      { entity: 'select.bridge', key: 'bridge', omitEmpty: true },
    ],
    submit: { service: 'create_wifi_network' },
  };
  assert.deepEqual(plannedCalls(config, { 'text.ssid': 'café', 'text.password': '', 'select.security': 'Open', 'select.bridge': '' }, new Set(), stateOf),
    [{ service: 'create_wifi_network', data: { ssid: 'café', security: 'Open' } }]);
});

test('saving the PPPoE password alone still names the user', () => {
  const config = {
    mode: 'edit',
    fields: [{ entity: 'text.user', key: 'username', always: true }, { entity: 'text.pw', key: 'password', omitEmpty: true }],
    submit: { service: 'set_pppoe_credentials' },
  };
  assert.deepEqual(plannedCalls(config, { 'text.user': 'stored-user', 'text.pw': 'new' }, new Set(['text.pw']), stateOf),
    [{ service: 'set_pppoe_credentials', data: { username: 'stored-user', password: 'new' } }]);
});

test('the zone form makes one call per interface whose zone was changed', () => {
  const field = (name) => ({ entity: `select.${name}`, key: 'zone', service: { name: 'set_interface_zone', data: { interface: name } } });
  const config = { mode: 'edit', fields: [field('lan0'), field('guest0'), field('wan0')], submit: {} };
  const values = { 'select.lan0': 'home', 'select.guest0': 'home', 'select.wan0': 'external' };
  assert.deepEqual(plannedCalls(config, values, new Set(['select.guest0']), stateOf),
    [{ service: 'set_interface_zone', data: { interface: 'guest0', zone: 'home' } }]);
  assert.deepEqual(plannedCalls(config, values, new Set(), stateOf), []);
});

test('a delete names its network when it runs', () => {
  assert.deepEqual(actionData({ service: 'delete_wifi_network', dataFrom: { ssid: 'text.name' } }, stateOf), { ssid: 'guests' });
});

test('an error of the integration is read back into the agent\'s codes', () => {
  assert.deepEqual(agentFailure(refusal('refused_interface_uplink', { reason: 'interface-uplink', interface: 'wan0' })),
    { failed: 'refused', detail: 'interface-uplink', interface: 'wan0' });
  assert.deepEqual(agentFailure(refusal('refused_zone_inactive', { reason: 'zone-inactive', interface: '' })),
    { failed: 'refused', detail: 'zone-inactive' });
  assert.deepEqual(agentFailure(refusal('failed_unknown_network', { detail: '' })), { failed: 'unknown-network', detail: '' });
  assert.deepEqual(agentFailure(refusal('failed_other', { code: 'quota', detail: 'x' })), { failed: 'quota', detail: 'x' });
  assert.equal(agentFailure(refusal('cannot_connect')), null);
  assert.equal(agentFailure({ code: 'home_assistant_error', message: 'Unauthorized' }), null);
});

// Every code the agent's admin actions answer (the integration's actions.py lists the same).
const FAILURES = ['invalid', 'refused', 'permanent', 'runtime', 'unavailable', 'unknown-network', 'exists', 'unknown-bridge',
  'no-config', 'primary', 'no-change', 'write', 'apply', 'save'];
const REASONS = ['zone-inactive', 'interface-unknown', 'interface-uplink', 'interface-public', 'interface-unaddressed', 'network-unreadable'];
const INVALID = ['security', 'ssid-length', 'ssid-characters', 'password-sae', 'password-wpa2', 'username', 'characters', 'interface', 'zone'];
const ERRORS = ['not_configured', 'missing_field', 'cannot_connect', 'invalid_auth', 'timeout', 'agent_error'];
const DONE = ['admin.done.create_wifi_network', 'admin.done.update_wifi_network', 'admin.done.delete_wifi_network',
  'admin.done.set_interface_zone', 'admin.done.set_pppoe_credentials.restarted', 'admin.done.set_pppoe_credentials.inactive'];

for (const language of ['en', 'fr']) {
  test(`${language}: every failure, reason, field and outcome has a sentence`, () => {
    const t = makeTranslator(language);
    const clean = (text, what) => {
      assert.ok(!/admin\.|\{/.test(text), `${language}: ${what} is not worded: ${text}`);
      return text;
    };
    for (const failed of FAILURES) clean(failureText(t, { failed, detail: 'x', interface: 'eth9' }), failed);
    // failureText shows a code it has no words for as it is: the dictionary itself must hold each one.
    const dict = dictionaryFor(language);
    for (const detail of REASONS) {
      assert.ok(dict[`admin.reason.${detail}`], `${language}: reason ${detail} has no wording`);
      clean(failureText(t, { failed: 'refused', detail, interface: 'eth9' }), detail);
    }
    for (const detail of INVALID) {
      assert.ok(dict[`admin.invalid.${detail}`], `${language}: invalid ${detail} has no wording`);
      clean(failureText(t, { failed: 'invalid', detail }), detail);
    }
    for (const key of ERRORS) clean(errorText(t, admin, refusal(key, { field: 'port', reason: 'x' })), key);
    for (const key of DONE) clean(t(key), key);
    clean(t('admin.adminOnly'), 'adminOnly');
    clean(t('admin.noIntegration'), 'noIntegration');
  });
}

test('the French dictionary of the actions has the keys of the English one, and other words', () => {
  const keys = (language) => Object.keys(dictionaryFor(language)).filter((k) => k.startsWith('admin.')).sort();
  assert.deepEqual(keys('fr'), keys('en'));
  for (const key of keys('en')) assert.notEqual(dictionaryFor('fr')[key], dictionaryFor('en')[key], key);
});

test('a refusal is worded from its codes, never from the English message', () => {
  const err = refusal('refused_interface_uplink', { reason: 'interface-uplink', interface: 'wan0' });
  assert.equal(errorText(makeTranslator('fr'), admin, err),
    'Refusé, rien n’a été modifié : l’interface wan0 porte une route par défaut (une sortie Internet ou VPN).');
  assert.ok(!errorText(makeTranslator('en'), admin, err).includes('english words'));
});

test('a user who is not an administrator is told so, whatever Home Assistant answered', () => {
  const unauthorized = { code: 'home_assistant_error', message: 'Unauthorized' };
  assert.equal(errorText(makeTranslator('en'), guest, unauthorized),
    'Only a Home Assistant administrator can change this. Nothing was sent.');
  assert.match(errorText(makeTranslator('fr'), guest, unauthorized), /^Seul un administrateur/);
});

test('a Home Assistant without the integration says what is missing', () => {
  assert.match(errorText(makeTranslator('en'), { user: { is_admin: true }, services: {} }, { code: 'not_found', message: 'x' }),
    /integration is not installed/);
});

test('an error nobody foresaw shows Home Assistant\'s own message', () => {
  assert.equal(errorText(makeTranslator('en'), admin, { code: 'unknown_error', message: 'boom' }),
    'Home Assistant refused the request: boom');
});

test('the PPPoE outcome says whether the link restarted', () => {
  assert.equal(doneKey('admin.done.set_pppoe_credentials', { ok: true, restarted: true }), 'admin.done.set_pppoe_credentials.restarted');
  assert.equal(doneKey('admin.done.set_pppoe_credentials', { ok: true, restarted: false }), 'admin.done.set_pppoe_credentials.inactive');
  assert.equal(doneKey('admin.done.update_wifi_network', { ok: true, applied: 'reload' }), 'admin.done.update_wifi_network');
});
