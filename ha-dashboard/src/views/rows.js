// Table rows shared by several views (table-card.js).

import { restartAction, vmActions } from './host-actions.js';

export const SERVICE_COLUMNS = (t) => [
  { key: 'name', label: t('col.name'), sortable: true },
  { key: 'state', label: t('col.state'), sortable: true },
  { key: 'since', label: t('col.since') },
  { key: 'action', label: '', align: 'end' },
];

export function serviceRows(m, t, offers) {
  return m.services.map((s) => ({
    entity: s.status,
    cells: {
      name: { text: t.service(s.name) },
      state: { entity: s.status, dot: true },
      since: { entity: s.status, kind: 'since', muted: true },
    },
    actions: [restartAction(s, t, offers)].filter(Boolean),
  }));
}

export const VM_COLUMNS = SERVICE_COLUMNS;

export function vmRows(m, t, offers) {
  return m.vms.map((v) => ({
    entity: v.state,
    cells: {
      name: { text: v.name },
      state: { entity: v.state, dot: true },
      since: { entity: v.state, kind: 'since', muted: true },
    },
    actions: vmActions(v, t, offers),
  }));
}
