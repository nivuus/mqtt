import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failureText, ruleOf, ruleText } from '../src/edit/zone-card.js';
import { makeTranslator } from '../src/i18n/index.js';

test('zone list items become the rule the agent expects', () => {
  assert.deepEqual(ruleOf('service', 'ssh'), { kind: 'service', service: 'ssh' });
  assert.deepEqual(ruleOf('port', '3478/udp'), { kind: 'port', port: '3478', protocol: 'udp' });
  assert.deepEqual(ruleOf('forward', { port: '47984', proto: 'tcp', toport: '47984', toaddr: '192.168.3.2' }),
    { kind: 'forward', port: '47984', protocol: 'tcp', toaddr: '192.168.3.2', toport: '47984' });
});

test('rules read as firewalld writes them', () => {
  assert.equal(ruleText({ kind: 'service', service: 'ssh' }), 'ssh');
  assert.equal(ruleText({ kind: 'port', port: '6000-6010', protocol: 'tcp' }), '6000-6010/tcp');
  assert.equal(ruleText({ kind: 'forward', port: '80', protocol: 'tcp', toaddr: '192.168.3.2', toport: '8080' }), '80/tcp → 192.168.3.2:8080');
});

test('a refusal names the interface that keeps the zone from being local, in the user language', () => {
  const refused = { ok: false, failed: 'refused', detail: 'interface-uplink', interface: 'enp1s0' };
  const en = failureText(makeTranslator('en'), refused, 'ssh');
  assert.match(en, /^The agent refused ssh: interface enp1s0 of this zone carries a default route/);
  const fr = failureText(makeTranslator('fr'), refused, 'ssh');
  assert.match(fr, /^L’agent a refusé ssh : l’interface enp1s0 de cette zone porte une route par défaut/);
});

test('every refusal reason the agent can send is worded in both dictionaries', () => {
  const reasons = ['zone-inactive', 'interface-unknown', 'interface-uplink', 'interface-public', 'interface-unaddressed', 'network-unreadable'];
  for (const language of ['en', 'fr']) {
    const t = makeTranslator(language);
    for (const detail of reasons) {
      const text = failureText(t, { failed: 'refused', detail, interface: 'eth9' }, 'ssh');
      assert.ok(!text.includes('zone.reason.'), `${language}: ${detail} has no wording`);
      assert.ok(!text.includes('{'), `${language}: ${detail} left a placeholder: ${text}`);
    }
  }
  assert.notEqual(failureText(makeTranslator('fr'), { failed: 'refused', detail: 'zone-inactive' }, 'ssh'),
    failureText(makeTranslator('en'), { failed: 'refused', detail: 'zone-inactive' }, 'ssh'));
});

test('field and firewalld failures keep their wording', () => {
  const t = makeTranslator('en');
  assert.equal(failureText(t, { failed: 'invalid', detail: 'port' }, 'x'), 'The agent refused x: invalid port.');
  assert.equal(failureText(t, { failed: 'permanent', detail: 'ALREADY_ENABLED' }, 'ssh'), 'firewalld refused ssh; nothing changed. ALREADY_ENABLED');
});
