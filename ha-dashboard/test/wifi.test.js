import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildModel } from '../src/model/index.js';
import { selectAgentEntries } from '../src/registry.js';
import { makeTranslator } from '../src/i18n/index.js';
import { wifi } from '../src/views/wifi.js';
import { choiceOf, plannedCalls } from '../src/edit/admin-service.js';

const host = JSON.parse(readFileSync(new URL('./fixtures/host.json', import.meta.url)));
const RADIO = 'sensor.nivuus_network_wifi_5_ghz_radio';

/** The fixture with what an agent that knows the new settings publishes. */
function withSettings() {
  const states = structuredClone(host.states);
  states['sensor.nivuus_network_wifi_home_status'].attributes = { hidden: false, isolated: false, bands: ['2.4', '5'], main: true };
  states['sensor.nivuus_network_wifi_guest_status'].attributes = { hidden: true, isolated: true, bands: ['2.4', '5'], main: false };
  states[RADIO] = { entity_id: RADIO, state: '36', attributes: {
    setting: '36/80', configured: '36/80', options: ['36/20', '36/80', '52/80'], radar: ['52/80'], radar_listen_s: 60 } };
  const entries = [...host.entries, { entity_id: RADIO, platform: 'mqtt', unique_id: 'nivuus_hostapd_manager_radio_5ghz', disabled_by: null }];
  return buildModel(selectAgentEntries(entries), states);
}

const t = makeTranslator('fr');
const everything = () => true;
const forms = (v) => v.sections.flatMap((s) => s.cards).filter((c) => c.type === 'custom:nivuus-form-card');
const field = (form, attribute) => form.fields.find((f) => f.attribute === attribute);

test('each network offers hidden and isolation; only a network that is no radio main one offers bands', () => {
  const [home, guest] = forms(wifi(withSettings(), t, everything));
  assert.ok(field(home, 'hidden') && field(home, 'isolated'));
  assert.equal(field(home, 'bands'), undefined);
  assert.deepEqual(field(guest, 'bands').choices.map((c) => c.value), [['2.4', '5'], ['2.4'], ['5']]);
});

test('a choice field reads what the agent publishes and sends the value, not its key', () => {
  const [, guest] = forms(wifi(withSettings(), t, everything));
  const hidden = field(guest, 'hidden');
  assert.equal(choiceOf(hidden, { hidden: true }), 'hidden');
  const bands = field(guest, 'bands');
  assert.equal(choiceOf(bands, { bands: ['2.4', '5'] }), 'both');
  const values = { [`${bands.entity}#bands`]: '5', [`${hidden.entity}#hidden`]: 'shown' };
  const dirty = new Set(Object.keys(values));
  const [call] = plannedCalls(guest, values, dirty, () => 'guests');
  assert.deepEqual(call, { service: 'update_wifi_network', data: { ssid: 'guests', hidden: false, bands: ['5'] } });
});

test('an integration that does not declare a field never gets it', () => {
  const older = (service, f) => !f;
  const networks = forms(wifi(withSettings(), t, older)).filter((f) => f.submit.service === 'update_wifi_network');
  assert.equal(networks.length, 2);
  for (const form of networks) assert.ok(form.fields.every((f) => !f.attribute));
});

test('without the agent publishing them, no new field and no radio', () => {
  const v = wifi(buildModel(selectAgentEntries(host.entries), host.states), t, everything);
  const [home] = forms(v);
  // The fields exist but form-card shows them only while the attribute is published (here: absent).
  assert.equal(home.fields.filter((f) => f.attribute).every((f) => host.states[f.entity].attributes[f.attribute] === undefined), true);
  assert.equal(forms(v).some((f) => f.fields.some((x) => x.entity === RADIO)), false);
});

test('the 5 GHz radio offers the channels the agent lists, radar ones marked, and sends channel and width', () => {
  const radio = forms(wifi(withSettings(), t, everything)).find((f) => f.submit.service === 'set_wifi_radio');
  const choice = radio.fields[0];
  assert.deepEqual(choice.choices.map((c) => c.label), ['Canal 36 · 20 MHz', 'Canal 36 · 80 MHz', 'Canal 52 · 80 MHz · radar']);
  assert.equal(choiceOf(choice, { configured: '36/80' }), '36/80');
  assert.ok(radio.submit.confirm && radio.hint.includes('60'));
  const values = { [`${RADIO}#configured`]: '52/80' };
  const [call] = plannedCalls(radio, values, new Set(Object.keys(values)), () => '');
  assert.deepEqual(call, { service: 'set_wifi_radio', data: { band: '5', channel: 52, width: 80 } });
  assert.equal(forms(wifi(withSettings(), t, (s) => s !== 'set_wifi_radio')).some((f) => f.submit.service === 'set_wifi_radio'), false);
});
