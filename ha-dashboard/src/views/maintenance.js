// "Maintenance": every update (Debian packages and container images) in one
// table, Home Assistant backups, security events.

import { list, row, table, section, view } from '../cards.js';

export function maintenance(m, t, backups) {
  return view('maintenance', t('view.maintenance'), [
    section([updatesTable(m.updates, t)], { column_span: 2 }),
    section([
      backups.length ? list(t('section.backups'), 'mdi:backup-restore', backups.map((b) => row(b, undefined, { name: { type: 'entity' } }))) : null,
    ]),
    section([security(m.security, t)]),
  ], { max_columns: 2 });
}

/**
 * The Debian packages, then every container image: installed and latest
 * version, an Install action on the rows that have an update (confirmed
 * through Home Assistant), and the rows already up to date folded away.
 * A row opens Home Assistant's update dialog, with the release notes (for
 * Debian, the list of packages).
 */
export function updatesTable(u, t) {
  const install = (entity, confirm) => [{
    label: t('action.install'), icon: 'mdi:download',
    when: { entity, states: ['on'] },
    tap_action: {
      action: 'perform-action', perform_action: 'update.install', target: { entity_id: entity },
      confirmation: { text: confirm },
    },
  }];
  const line = (entity, name, confirm, versions = true) => ({
    entity,
    fold: { entity, states: ['off'] },
    cells: {
      name: { text: name },
      status: { entity, dot: true, tones: { on: 'warn', off: 'ok' } },
      installed: versions ? { entity, kind: 'attribute', attribute: 'installed_version', muted: true } : { text: '' },
      latest: { entity, kind: 'attribute', attribute: 'latest_version', muted: true },
    },
    actions: install(entity, confirm),
  });
  const rows = [
    // The agent reports "Installed" / "174 packages" as the versions of the Debian row.
    u.apt && line(u.apt, t('name.apt'), t('confirm.aptUpgrade'), false),
    ...u.containers.map((c) => line(c.entity, c.title, t('confirm.containerUpdate', { name: c.title }))),
  ];
  return table(t('section.updates'), 'mdi:update', [
    { key: 'name', label: t('col.name'), sortable: true },
    { key: 'status', label: t('col.state'), sortable: true },
    { key: 'installed', label: t('col.installed') },
    { key: 'latest', label: t('col.latest') },
    { key: 'action', label: '', align: 'end' },
  ], rows, { fold: { label: t('table.upToDate') } });
}

/** The last security events, each with its detail under it (user, address, file…). */
function security(s, t) {
  return list(t('section.security'), 'mdi:shield-account', [
    row(s.sshLogin, t('name.lastSsh'), { secondary_info: ['user', 'ip', 'method'] }),
    row(s.fail2ban, t('name.lastBan'), { secondary_info: 'ip' }),
    row(s.virus, t('name.lastVirus'), { secondary_info: ['virus_name', 'file'] }),
    row(s.syslogError, t('name.lastSyslogError'), { secondary_info: 'message' }),
    row(s.event, t('name.lastEvent'), { secondary_info: ['type', 'unit', 'result'] }),
    row(s.alert, t('name.alert')),
  ]);
}

/**
 * Home Assistant's own backup entities (the `backup` integration), found in
 * the registry the frontend already holds: they are not the agent's, but a
 * server maintenance page without them would be missing its safety net.
 */
export function backupEntities(hass) {
  return Object.values(hass.entities ?? {})
    .filter((e) => e.platform === 'backup' && !e.hidden)
    .map((e) => e.entity_id)
    .sort();
}
