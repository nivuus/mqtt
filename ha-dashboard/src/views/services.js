// "Services & VMs": host services and VMs as tables, game streaming as a list.

import { list, row, table, section, view, when } from '../cards.js';
import { serviceRows, SERVICE_COLUMNS, vmRows, VM_COLUMNS } from './rows.js';

export function services(m, t, offers) {
  const g = m.gaming;
  return view('services', t('view.services'), [
    section([
      table(t('section.hostServices'), 'mdi:cogs', SERVICE_COLUMNS(t), serviceRows(m, t, offers)),
      table(t('section.vms'), 'mdi:monitor', VM_COLUMNS(t), vmRows(m, t, offers)),
    ], { column_span: 2 }),
    section([
      list(t('section.gaming'), 'mdi:controller', [
        row(g.streaming, t('name.streaming')),
        row(g.streamingService, t('name.streamingService')),
        row(g.splitLockActive, t('name.splitLock')),
        // The split lock history says something only once there was one.
        ...[row(g.splitLockCount, t('name.splitLockCount')), row(g.splitLockLast, t('name.splitLockLast'))]
          .map((r) => r && (g.splitLockCount ? { type: 'conditional', conditions: [when.above(g.splitLockCount, 0)], row: r } : r)),
      ]),
    ], { column_span: 2 }),
  ], { max_columns: 2 });
}
