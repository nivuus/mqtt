// The firewall part of the Network tab: firewalld's state, the interfaces that
// carry no network of their own (VLAN parents, bridge ports) with their zone,
// then one line per zone that opens into its editor. The networks' own zones
// are changed in the networks table above. Every change is an admin-only
// action of the nivuus_wizard integration.

import { entities, row, section, zoneCard, formCard, adminTap } from '../cards.js';
import { restartRow } from './host-actions.js';

/** The sections of the firewall part; `routed` names the interfaces the networks table shows. */
export function firewallSections(m, t, offers, routed) {
  const f = m.firewall;
  const firewalld = m.services.find((s) => s.name === 'firewalld');
  // Zones holding no interface and no rule are firewalld's stock ones: noise.
  const zones = f.zones.filter((z) => z.interfaces.length || z.ruleCount);
  return [
    section([
      { type: 'heading', heading: t('section.firewall'), icon: 'mdi:shield-check' },
      entities([
        row(firewalld?.status, t('name.firewalld')),
        row(f.activeZones, t('name.activeZones')),
        restartRow(firewalld, t, offers, t('action.restartFirewalld'), t('confirm.firewallRestart')),
      ], { state_color: true, grid_options: { columns: 'full' } }),
      technicalInterfaces(f, t, routed),
    ], { column_span: 2 }),
    section(zones.map((z) => zoneCard(z)), { column_span: 2 }),
  ];
}

/** The zone of an interface as a choice in a table cell (table-card.js). */
export const zoneChoice = (i, t) => (i.zoneSelect ? {
  select: {
    entity: i.zoneSelect, key: 'zone',
    tap_action: adminTap('set_interface_zone', { interface: i.name }, t('confirm.zoneChange')),
  },
} : { text: '—' });

/** One select per interface that is not a network; Save moves each one whose zone was changed. */
function technicalInterfaces(f, t, routed) {
  return formCard(t('section.technicalInterfaces'), 'mdi:ethernet', {
    mode: 'edit',
    hint: t('help.zoneChange'),
    fields: f.interfaces.filter((i) => !routed.has(i.name)).map((i) => ({
      entity: i.zoneSelect, key: 'zone', label: t.iface(i.name),
      service: { name: 'set_interface_zone', data: { interface: i.name } },
    })),
    submit: { done: 'admin.done.set_interface_zone', label: t('action.save'), icon: 'mdi:content-save', confirm: t('confirm.zoneChange') },
  });
}
