import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildModel } from '../src/model/index.js';
import { selectAgentEntries } from '../src/registry.js';
import { makeTranslator } from '../src/i18n/index.js';
import { VIEWS, buildView } from '../src/views/index.js';

const host = JSON.parse(readFileSync(new URL('./fixtures/host.json', import.meta.url)));
const entries = selectAgentEntries(host.entries);
const known = new Set(host.entries.map((e) => e.entity_id));
const hass = { entities: { 'sensor.backup_state': { entity_id: 'sensor.backup_state', platform: 'backup' } } };
known.add('sensor.backup_state');

function ctx(language = 'fr', list = entries) {
  return {
    m: buildModel(list, host.states),
    t: makeTranslator(language),
    nav: (path) => ({ action: 'navigate', navigation_path: `/server/${path}` }),
    hass,
    agentFound: list.length > 0,
  };
}

function* walk(node, path = '$') {
  yield [node, path];
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) yield* walk(v, `${path}.${k}`);
  }
}

const KEY_PREFIXES = /^(view|section|name|action|confirm|help|col|empty|attention|bridge|disk|service|dashboard)\.[\w.]+$/;

for (const { key } of VIEWS) {
  test(`view ${key}: well-formed sections view`, () => {
    const v = buildView(key, ctx());
    assert.equal(v.type, 'sections');
    assert.equal(v.path, key);
    assert.ok(v.sections.length > 0);
    for (const s of v.sections) {
      assert.equal(s.type, 'grid');
      assert.ok(s.cards.length > 0);
    }
  });

  test(`view ${key}: only real entities, no undefined, no raw key`, () => {
    const v = buildView(key, ctx());
    for (const [node, path] of walk(v)) {
      assert.notEqual(node, undefined, `undefined at ${path}`);
      assert.ok(!(typeof node === 'number' && Number.isNaN(node)), `NaN at ${path}`);
      if (typeof node === 'string') {
        assert.doesNotMatch(node, KEY_PREFIXES, `untranslated key at ${path}`);
        // A count the card fills live, from the states it sees.
        if (!/\.(fold\.label|text\.some)$/.test(path)) assert.doesNotMatch(node, /\{\w+\}/, `unfilled placeholder at ${path}`);
      }
      if (node && typeof node === 'object' && typeof node.entity === 'string') {
        assert.ok(known.has(node.entity), `unknown entity ${node.entity} at ${path}`);
      }
    }
  });
}

test('every press that interrupts something asks first', () => {
  const risky = /restart|stop|delete|apply|add_hotspot|reload|forward|port|service_btn|save|battery_test/;
  for (const { key } of VIEWS) {
    for (const [node] of walk(buildView(key, ctx()))) {
      if (node?.tap_action?.perform_action !== 'button.press') continue;
      const entity = node.tap_action.target.entity_id;
      if (/check_now|test_pppoe/.test(entity)) continue;
      if (risky.test(entity)) assert.ok(node.tap_action.confirmation?.text, `no confirmation on ${entity}`);
    }
  }
});

test('every edit form saves through an admin-only action, with a confirmation and an outcome', () => {
  const actions = new Set();
  for (const { key } of VIEWS) {
    for (const [node] of walk(buildView(key, ctx()))) {
      if (node?.type !== 'custom:nivuus-form-card') continue;
      for (const action of [node.submit, node.remove].filter(Boolean)) {
        assert.equal(action.entity, undefined, `${node.title}: an action still presses ${action.entity}`);
        assert.ok(action.confirm, `${node.title}: no confirmation`);
        assert.match(action.done, /^admin\.done\./, `${node.title}: no outcome text`);
        if (action.service) actions.add(action.service);
      }
      assert.ok(node.submit.service || node.fields.every((f) => f.service), `${node.title}: Save calls nothing`);
      for (const f of node.fields) {
        // An input, or a choice read from a read-only sensor's attribute (form-card.js).
        if (f.attribute) assert.ok(f.entity.startsWith('sensor.') && f.choices.length > 1, `${f.entity}: a choice field without choices`);
        else assert.match(f.entity, /^(text|select)\./, `${f.entity} is not an input`);
        assert.ok(f.key, `${f.entity} has no place in the action's data`);
        if (f.service) actions.add(f.service.name);
      }
      // What is left to a button press changes nothing on the host.
      for (const x of node.extra ?? []) assert.match(x.entity, /test_(pppoe_)?connection/, `${x.entity} is pressed from a form`);
    }
  }
  assert.deepEqual([...actions].sort(), ['create_wifi_network', 'delete_wifi_network', 'set_interface_zone',
    'set_pppoe_credentials', 'update_wifi_network']);
});

test('no view lets a tap reach an entity that changes the firewall, a Wi-Fi network or the PPPoE credentials', () => {
  const admin = /zone_select|hostapd_manager_(network_\d+_|new_|add_hotspot)|pppoe_credentials_(username|password|save)/;
  for (const { key } of VIEWS) {
    for (const [node] of walk(buildView(key, ctx()))) {
      const target = node?.tap_action?.target?.entity_id;
      if (target) assert.doesNotMatch(target, admin, `${key}: a tap presses ${target}`);
      // A table row with an entity opens its more-info dialog, where a select can be changed.
      if (node?.type === 'custom:nivuus-table-card') {
        for (const r of node.rows) assert.ok(!/^(select|text|button)\./.test(r.entity ?? ''), `${key}: a row opens ${r.entity}`);
      }
    }
  }
});

test('each zone with rules or interfaces gets an editor, and each interface one place to change its zone', () => {
  const nodes = [...walk(buildView('network', ctx()))].map(([n]) => n);
  const cards = nodes.filter((n) => n?.type === 'custom:nivuus-zone-card');
  assert.deepEqual(cards.map((c) => c.zone).sort(), ['docker', 'drop', 'external', 'home', 'internal', 'public', 'trusted']);
  assert.ok(cards.find((c) => c.zone === 'home').interfaces.includes('localBridge'));
  // A network's zone is chosen in its row of the networks table; the other interfaces' in the form.
  const inTable = nodes.filter((n) => n?.select?.tap_action?.perform_action === 'nivuus_wizard.set_interface_zone')
    .map((n) => n.select.tap_action.data.interface);
  const form = nodes.find((n) => n?.type === 'custom:nivuus-form-card' && n.fields.every((f) => f.service?.name === 'set_interface_zone'));
  const inForm = form.fields.map((f) => f.service.data.interface);
  assert.ok(inTable.includes('localBridge'));
  assert.deepEqual(inTable.filter((i) => inForm.includes(i)), []);
  const all = buildModel(entries, host.states).firewall.interfaces.map((i) => i.name);
  const shown = nodes.filter((n) => n?.cells?.zone?.entity).length;
  assert.equal(inTable.length + inForm.length + shown, all.length);
  for (const n of nodes.filter((x) => x?.select)) assert.ok(n.select.tap_action.confirmation?.text, 'a zone choice asks first');
  const m = buildModel(entries, host.states);
  for (const up of [...m.wan.map((i) => i.name), m.pppoe.iface]) assert.ok(!inTable.includes(up), `${up} never offers a move`);
});

test('the overview shows the all-clear note only when no check fails', () => {
  const [attention] = buildView('overview', ctx()).sections;
  const note = attention.cards.find((c) => c.type === 'markdown');
  const [not] = note.visibility;
  assert.equal(not.condition, 'not');
  assert.equal(not.conditions[0].condition, 'or');
  assert.ok(not.conditions[0].conditions.length >= 5);
});

test('without any agent entity, each view explains why it is empty', () => {
  const v = buildView('network', ctx('en', []));
  assert.match(v.sections[0].cards[0].content, /mqtt-system-agent/);
});

test('English labels too', () => {
  const v = buildView('overview', ctx('en'));
  assert.equal(v.title, 'Overview');
});
