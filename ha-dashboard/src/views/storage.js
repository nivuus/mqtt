// "Storage": filesystems and disks as tables, the disk error counters under
// them, and the Windows VM's own disk while the VM runs.

import { list, row, table, section, view, when } from '../cards.js';

// Usage from which a filesystem is drawn amber, then red (percent).
const WARN = 85;
const FULL = 95;

export function storage(m, t) {
  const s = m.storage;
  return view('storage', t('view.storage'), [
    section([
      filesystems(s, t),
      disks(s, t),
      list(t('section.hardware'), 'mdi:alert-octagon-outline', [row(s.hardwareErrors, t('name.hardwareErrors'))]),
    ], { column_span: 2 }),
    section([windowsDisk(s.windowsDisk, t)], { column_span: 2 }),
  ], { max_columns: 2 });
}

/**
 * The VM's C: drive, read through the guest: unknown while the VM is off. Its rows show
 * only while it is read; otherwise one line says why there is nothing.
 */
function windowsDisk(w, t) {
  if (!w.usage) return null;
  const read = [when.stateNot(w.usage, 'unknown'), when.stateNot(w.usage, 'unavailable')];
  const only = (r) => r && { type: 'conditional', conditions: read, row: r };
  return list(t('section.windowsDisk'), 'mdi:microsoft-windows', [
    only(row(w.usage, t('name.usage'))),
    only(row(w.available, t('name.free'))),
    only(row(w.read, t('name.read'))),
    only(row(w.write, t('name.write'))),
    { type: 'conditional', conditions: [{ condition: 'or', conditions: [when.state(w.usage, 'unknown'), when.state(w.usage, 'unavailable')] }],
      row: { type: 'text', name: t('name.usage'), text: t('name.windowsDiskUnread'), icon: 'mdi:power-sleep' } },
  ]);
}

function filesystems(s, t) {
  const rows = s.filesystems.map((fs) => ({
    entity: fs.usage,
    cells: {
      mount: { text: fs.mount },
      usage: { entity: fs.usage, numeric: true, dot: true, levels: { warn: WARN, bad: FULL } },
      free: fs.available ? { entity: fs.available, numeric: true } : { text: '—' },
      size: { entity: fs.usage, kind: 'attribute', attribute: 'total_gb', numeric: true, muted: true },
    },
  }));
  return table(t('section.filesystems'), 'mdi:folder-multiple', [
    { key: 'mount', label: t('col.mount'), sortable: true },
    { key: 'usage', label: t('name.usage'), sortable: true, align: 'end' },
    { key: 'free', label: t('name.free'), sortable: true, align: 'end' },
    { key: 'size', label: t('col.sizeGb'), sortable: true, align: 'end' },
  ], rows);
}

function disks(s, t) {
  const rows = s.disks.map((d) => ({
    entity: d.health,
    cells: {
      name: { text: t.disk(d.name) },
      health: { entity: d.health, dot: true },
      read: d.read ? { entity: d.read, numeric: true } : { text: '—' },
      write: d.write ? { entity: d.write, numeric: true } : { text: '—' },
      totalRead: { entity: d.totalRead, numeric: true, muted: true },
      totalWritten: { entity: d.totalWritten, numeric: true, muted: true },
    },
  }));
  return table(t('section.disks'), 'mdi:harddisk', [
    { key: 'name', label: t('col.disk'), sortable: true },
    { key: 'health', label: t('name.smart'), sortable: true },
    { key: 'read', label: t('name.read'), sortable: true, align: 'end' },
    { key: 'write', label: t('name.write'), sortable: true, align: 'end' },
    { key: 'totalRead', label: t('name.totalRead'), sortable: true, align: 'end' },
    { key: 'totalWritten', label: t('name.totalWritten'), sortable: true, align: 'end' },
  ], rows);
}
