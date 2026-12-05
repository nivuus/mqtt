import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTranslator, dictionaryFor } from '../src/i18n/index.js';
import enLabels from '../src/i18n/en-labels.js';
import enMessages from '../src/i18n/en-messages.js';
import frLabels from '../src/i18n/fr-labels.js';
import frMessages from '../src/i18n/fr-messages.js';
import enEdit from '../src/i18n/en-edit.js';
import frEdit from '../src/i18n/fr-edit.js';
import enAdmin from '../src/i18n/en-admin.js';
import frAdmin from '../src/i18n/fr-admin.js';

test('French has every English key and nothing else', () => {
  const en = Object.keys({ ...enLabels, ...enMessages }).sort();
  const fr = Object.keys({ ...frLabels, ...frMessages }).sort();
  assert.deepEqual(fr, en);
});

test('regional tags use their base language; unknown languages fall back to English', () => {
  assert.equal(dictionaryFor('fr-CA'), dictionaryFor('fr'));
  assert.equal(makeTranslator('ja')('view.overview'), 'Overview');
  assert.equal(makeTranslator('fr')('view.overview'), 'Aperçu');
});

test('placeholders are filled, unknown names keep their raw form', () => {
  const t = makeTranslator('fr');
  assert.equal(t('section.editNetwork', { ssid: 'Maison' }), 'Modifier Maison');
  assert.equal(t.bridge('localBridge'), 'Réseau de la maison');
  assert.equal(t.bridge('labBridge'), 'labBridge');
  assert.equal(t.disk('sdz'), 'Disque sdz');
});

test('the reservation and DHCP refusal strings exist in both languages', () => {
  const en = { ...enLabels, ...enMessages, ...enEdit, ...enAdmin };
  const fr = { ...frLabels, ...frMessages, ...frEdit, ...frAdmin };
  const wanted = Object.keys(en).filter((k) => k.startsWith('reservation.') || k.startsWith('admin.dhcp.') || k === 'col.fixed');
  assert.ok(wanted.length >= 24, `only ${wanted.length} keys`);
  assert.deepEqual(Object.keys(fr).filter((k) => wanted.includes(k)).sort(), wanted.sort());
  assert.deepEqual(Object.keys(fr).sort(), Object.keys(en).sort());
});
