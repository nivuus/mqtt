// "Firewall": where each interface sits, a form that moves interfaces between
// zones, then one editor per zone (its interfaces, services, ports and
// forwards, each removable, and an add form). Every change is an admin-only
// action of the nivuus_wizard integration.

import { list, row, table, markdown, section, view, zoneCard, formCard } from '../cards.js';
import { restartRow } from './host-actions.js';

export function firewall(m, t, offers) {
  const f = m.firewall;
  const firewalld = m.services.find((s) => s.name === 'firewalld');
  // Zones holding no interface and no rule are firewalld's stock ones: noise.
  const zones = f.zones.filter((z) => z.interfaces.length || z.ruleCount);
  return view('firewall', t('view.firewall'), [
    section([
      markdown(`<ha-alert alert-type="info">${t('help.zoneChange')}</ha-alert>`, {
        text_only: true, grid_options: { columns: 'full' },
      }),
      zoneTable(f, t),
    ], { column_span: 2 }),
    section([zoneForm(f, t)]),
    section([
      list(t('section.firewall'), 'mdi:shield-check', [
        row(firewalld?.status, t('name.firewalld')),
        row(f.activeZones, t('name.activeZones')),
        restartRow(firewalld, t, offers, t('action.restartFirewalld'), t('confirm.firewallRestart')),
      ]),
    ], { column_span: 2 }),
    ...zones.map((z) => section([zoneCard(z)])),
  ], { max_columns: 2 });
}

/** One select per interface; Save moves each interface whose zone was changed. */
function zoneForm(f, t) {
  return formCard(t('section.zoneChange'), 'mdi:ethernet', {
    mode: 'edit',
    fields: f.interfaces.map((i) => ({
      entity: i.zoneSelect, key: 'zone', label: t.iface(i.name),
      service: { name: 'set_interface_zone', data: { interface: i.name } },
    })),
    submit: { done: 'admin.done.set_interface_zone', label: t('action.save'), icon: 'mdi:content-save', confirm: t('confirm.zoneChange') },
  });
}

/** Interfaces and their zone, read-only: the form beside it changes them. */
function zoneTable(f, t) {
  const masquerade = new Map(f.zones.map((z) => [z.name, z.masquerade]));
  const rows = f.interfaces.map((i) => ({
    cells: {
      name: { text: t.iface(i.name) },
      zone: { entity: i.zoneSelect },
      nat: masquerade.get(i.zone) ? { entity: masquerade.get(i.zone) } : { text: '—' },
    },
  }));
  return table(t('section.interfaces'), 'mdi:ethernet', [
    { key: 'name', label: t('col.interface'), sortable: true },
    { key: 'zone', label: t('col.zone'), sortable: true },
    { key: 'nat', label: t('name.masquerade') },
  ], rows);
}
