// "Overview": what needs attention first, then the vital signs, as lists in
// the style of Home Assistant's settings pages. Services and VMs have their
// own tab; a service that is down shows up under "Needs attention".

import { list, row, markdown, section, view, when } from '../cards.js';
import { attentionChecks, noneFailing } from './attention.js';
import { guestVpnState } from './host-actions.js';
import { COUNT_ROW_TYPE } from '../count-row.js';

export function overview(m, t, nav) {
  const checks = attentionChecks(m, t);
  return view('overview', t('view.overview'), [
    section([attention(checks, t), allFine(checks, t)], { column_span: 2 }),
    section([system(m, t), power(m, t)]),
    section([network(m, t), updates(m, t, nav)]),
  ], { max_columns: 2 });
}

/** One row per failing check; the card itself hides when nothing fails. */
function attention(checks, t) {
  const rows = checks.map((c) => ({
    type: 'conditional',
    conditions: [c.show],
    row: { entity: c.card.entity, name: c.card.name, ...(c.card.icon && { icon: c.card.icon }) },
  }));
  return list(t('section.attention'), 'mdi:alert-circle-outline', rows, {
    visibility: [{ condition: 'or', conditions: checks.map((c) => c.show) }],
  });
}

function allFine(checks, t) {
  return markdown(`<ha-alert alert-type="success">${t('attention.allFine')}</ha-alert>`, {
    visibility: [noneFailing(checks)],
    text_only: true,
    grid_options: { columns: 'full' },
  });
}

function system(m, t) {
  const root = m.storage.filesystems.find((f) => f.mount === '/');
  return list(t('section.system'), 'mdi:server', [
    row(m.cpu.load, t('name.cpu')),
    row(m.cpu.temp, t('name.cpuTemp')),
    row(m.memory.usage, t('name.memory')),
    row(root?.usage, t('name.rootDisk')),
    row(m.gpu.temp, t('name.gpuTemp')),
  ]);
}

function network(m, t) {
  const uplink = m.wan[0];
  const v = m.guestVpn;
  return list(t('section.network'), 'mdi:wan', [
    row(uplink?.traffic.down, t('name.download')),
    row(uplink?.traffic.up, t('name.upload')),
    // A state, not a toggle: switching goes through the admin action (host-actions.js).
    guestVpnState(v, t),
    // The tunnel only matters while the owner wants the VPN.
    v.state && (v.enabled
      ? { type: 'conditional', conditions: [when.state(v.enabled, 'on')], row: row(v.state, t('name.guestVpnState')) }
      : row(v.state, t('name.guestVpnState'))),
    // Networks nobody is on say nothing; the Network tab lists them all.
    ...m.bridges.map((b) => b.count && {
      type: 'conditional', conditions: [when.above(b.count, 0)],
      row: row(b.count, t('name.devicesOn', { bridge: t.bridge(b.name) }), { icon: 'mdi:devices' }),
    }),
  ]);
}

function power(m, t) {
  return list(t('section.power'), 'mdi:power-plug-battery', [
    row(m.ups.powerSource, t('name.mains')),
    row(m.ups.battery, t('name.upsBattery')),
    row(m.ups.runtime, t('name.upsRuntime')),
    row(m.ups.consumption, t('name.consumption')),
  ]);
}

/** How many updates wait, counted live; the Maintenance tab lists and installs them. */
function updates(m, t, nav) {
  const u = m.updates;
  const entities = [u.apt, ...u.containers.map((c) => c.entity)].filter(Boolean);
  if (!entities.length) return null;
  return list(t('section.updates'), 'mdi:update', [{
    type: COUNT_ROW_TYPE, name: t('name.updates'), icon: 'mdi:package-up', entities, state: 'on',
    text: { some: t('count.pending'), none: t('count.upToDate') },
    tap_action: nav('maintenance'),
  }]);
}
