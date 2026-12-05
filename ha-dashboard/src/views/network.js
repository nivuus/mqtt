// "Network": throughput and the networks in one table (with each one's
// firewall zone, changed in place), the guest VPN, the PPPoE fallback in one
// card, the devices of each network with their fixed addresses
// (edit/devices-card.js), then the firewall (firewall-section.js).

import { list, row, table, history, curve, section, view, formCard, devicesCard, when } from '../cards.js';
import { RESERVABLE_BRIDGES } from '../model/network.js';
import { guestVpnRows } from './host-actions.js';
import { firewallSections, zoneChoice } from './firewall-section.js';

export function network(m, t, offers) {
  const uplink = m.wan[0];
  const routed = routedInterfaces(m);
  const reservable = m.bridges.filter((b) => RESERVABLE_BRIDGES.includes(b.name));
  return view('network', t('view.network'), [
    section([
      uplink && history([curve(uplink.traffic.down, t('name.download')), curve(uplink.traffic.up, t('name.upload'))],
        { title: t('name.throughput6h'), hours_to_show: 6 }),
      interfaces(m, t, routed, offers),
    ], { column_span: 2 }),
    section([guestVpn(m, t, offers)]),
    section([pppoe(m, t)]),
    ...m.bridges.map((b) => {
      const fixable = RESERVABLE_BRIDGES.includes(b.name) ? m.reservations : undefined;
      return section([devicesCard(t('name.devicesOn', { bridge: t.bridge(b.name) }), b, b.devices, fixable, {
        // A reservation the agent cannot place goes to the first network that can have one.
        ...(fixable && b === reservable[0] && { orphans: reservable.slice(1).map((o) => o.devices).filter(Boolean) }),
        // The guest network says nothing while nobody is on it; the others list their fixed addresses.
        ...(!fixable && b.count && { visibility: [when.above(b.count, 0)] }),
      })], { column_span: 2 });
    }),
    ...firewallSections(m, t, offers, new Set(routed.map((i) => i.name))),
  ], { max_columns: 2 });
}

/** The interfaces that are networks: each bridge and each link the agent measures (uplink, PPPoE). */
function routedInterfaces(m) {
  const bridges = new Set(m.bridges.map((b) => b.name.toLowerCase()));
  return m.interfaces.filter((i) => bridges.has(i.name.toLowerCase()) || i.traffic.down);
}

/**
 * The networks the server routes, with the firewall zone each one sits in, changed in
 * place (admin-only, confirmed). Interfaces that only carry them (VLAN parents, bridge
 * ports) are in the firewall part below.
 */
function interfaces(m, t, routed, offers) {
  const bridges = new Map(m.bridges.map((b) => [b.name.toLowerCase(), b]));
  const uplinks = new Set(m.wan.map((i) => i.name));
  const name = (i) => {
    if (uplinks.has(i.name)) return t('name.uplink', { iface: i.name });
    if (i.name === m.pppoe.iface) return `${t('name.pppoeLink')} (${i.name})`;
    return t.iface(i.name);
  };
  const editable = offers('set_interface_zone');
  const rows = routed.map((i) => {
    const b = bridges.get(i.name.toLowerCase());
    const tr = i.traffic;
    return {
      cells: {
        name: { text: name(i) },
        subnet: b ? { entity: b.info } : { text: '—' },
        // The agent never moves an uplink (firewallChanges.ts): its zone is shown, not offered.
        zone: editable && !uplinks.has(i.name) && i.name !== m.pppoe.iface ? zoneChoice(i, t)
          : (i.zoneSelect ? { entity: i.zoneSelect } : { text: '—' }),
        devices: b ? { entity: b.count, numeric: true } : { text: '' },
        down: tr.down ? { entity: tr.down, numeric: true } : { text: '' },
        up: tr.up ? { entity: tr.up, numeric: true } : { text: '' },
        total: tr.totalDown ? { entity: tr.totalDown, numeric: true, muted: true } : { text: '' },
      },
    };
  });
  return table(t('section.networksRouted'), 'mdi:lan', [
    { key: 'name', label: t('col.network'), sortable: true },
    { key: 'subnet', label: t('col.subnet') },
    { key: 'zone', label: t('col.zone') },
    { key: 'devices', label: t('col.devices'), sortable: true, align: 'end' },
    { key: 'down', label: t('name.download'), sortable: true, align: 'end' },
    { key: 'up', label: t('name.upload'), sortable: true, align: 'end' },
    { key: 'total', label: t('name.totalDown'), sortable: true, align: 'end' },
  ], rows);
}

/** The VPN switch, then what only matters while it is wanted. */
function guestVpn(m, t, offers) {
  const v = m.guestVpn;
  const whileOn = (r) => r && (v.enabled ? { type: 'conditional', conditions: [when.state(v.enabled, 'on')], row: r } : r);
  return list(t('section.guestVpn'), 'mdi:shield-lock-outline', [
    ...guestVpnRows(v, t, offers),
    whileOn(row(v.state, t('name.guestVpnState'))),
    whileOn(row(v.exitIp, t('name.exitIp'))),
    // Guests fell back to the plain uplink: said only while it is so.
    v.onOrange && { type: 'conditional', conditions: [when.state(v.onOrange, 'on')], row: row(v.onOrange, t('name.guestsOnUplink')) },
  ]);
}

/** The fallback link: its state, then the credentials it would use. */
function pppoe(m, t) {
  const p = m.pppoe;
  return formCard(t('section.pppoe'), 'mdi:phone-classic', {
    mode: 'edit',
    hint: t('help.pppoeShort'),
    info: [
      { entity: p.connection, label: t('name.pppoeLink') },
      { entity: p.configFound, label: t('name.pppoeConfig') },
    ].filter((i) => i.entity),
    fields: [
      { entity: p.username, key: 'username', always: true, label: t('name.username'), required: true },
      // Write-only: the field shows empty, and an empty field keeps the stored password.
      { entity: p.password, key: 'password', omitEmpty: true, label: t('name.password') },
    ],
    submit: { service: 'set_pppoe_credentials', done: 'admin.done.set_pppoe_credentials',
      label: t('action.save'), icon: 'mdi:content-save', confirm: t('confirm.pppoeSave') },
    extra: [{ entity: p.test, label: t('action.testConnection'), icon: 'mdi:connection' }],
    status: p.lastAction,
  });
}
