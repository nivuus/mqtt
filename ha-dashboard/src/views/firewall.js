// "Firewall": where each interface sits, changed in place (one select per
// interface, Save moves the ones changed), firewalld's state, then one line per
// zone that opens into its editor (services, ports, forwards, an add form).
// Every change is an admin-only action of the nivuus_wizard integration.

import { list, row, section, view, zoneCard, formCard } from '../cards.js';
import { restartRow } from './host-actions.js';

export function firewall(m, t, offers) {
  const f = m.firewall;
  const firewalld = m.services.find((s) => s.name === 'firewalld');
  // Zones holding no interface and no rule are firewalld's stock ones: noise.
  const zones = f.zones.filter((z) => z.interfaces.length || z.ruleCount);
  return view('firewall', t('view.firewall'), [
    section([zoneForm(f, t)], { column_span: 2 }),
    section([
      list(t('section.firewall'), 'mdi:shield-check', [
        row(firewalld?.status, t('name.firewalld')),
        row(f.activeZones, t('name.activeZones')),
        restartRow(firewalld, t, offers, t('action.restartFirewalld'), t('confirm.firewallRestart')),
      ]),
    ], { column_span: 2 }),
    section(zones.map((z) => zoneCard(z)), { column_span: 2 }),
  ], { max_columns: 2 });
}

/** Interfaces and their zone: one select per interface; Save moves each interface whose zone was changed. */
function zoneForm(f, t) {
  return formCard(t('section.interfaces'), 'mdi:ethernet', {
    mode: 'edit',
    hint: t('help.zoneChange'),
    fields: f.interfaces.map((i) => ({
      entity: i.zoneSelect, key: 'zone', label: t.iface(i.name),
      service: { name: 'set_interface_zone', data: { interface: i.name } },
    })),
    submit: { done: 'admin.done.set_interface_zone', label: t('action.save'), icon: 'mdi:content-save', confirm: t('confirm.zoneChange') },
  });
}
