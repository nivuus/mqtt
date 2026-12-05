// Fixed DHCP addresses: what the devices card (devices-card.js) shows and sends,
// as pure functions of Home Assistant's states.
//
// The agent lists the reservations on one sensor (state: how many; attributes:
// `reservations`, `legacy`, `stale_bridges`, `foreign`, `hostsdir_configured`)
// and the devices seen on each bridge on another. Names and labels are shown as
// they are: a label may be in any script and is never cut or rewritten here.

import { failureText as adminFailureText, hasActions, isAdmin } from './admin-service.js';

// Same rule as the zone card's; the agent checks again.
export const IPV4 = '^((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])$';

const DHCP_REFUSALS = new Set(['not-connected', 'guest-network', 'wrong-network', 'reserved-address', 'address-taken',
  'address-leased', 'legacy', 'pending-restart', 'unknown-reservation', 'bridge-down']);

const attrs = (hass, entity) => hass.states?.[entity]?.attributes ?? {};
const known = (v) => (v && v !== 'Unknown' ? v : '');
const byAddress = (a, b) => a.ip.split('.').map(Number).reduce((d, n, i) => d || n - Number(b.ip.split('.')[i]), 0);

/** Devices connected now on the configured bridges, as the agent lists them. */
function connected(hass, config) {
  return (config.devices ?? []).flatMap((entity) => attrs(hass, entity).devices ?? [])
    .map((d) => ({ mac: String(d.mac).toLowerCase(), ip: d.ip, hostname: known(d.hostname), vendor: known(d.vendor) }));
}

/** The reservations, the legacy entries and the rows waiting for a restart, by address. */
export function rowsOf(hass, config) {
  const a = attrs(hass, config.reservations);
  const devices = new Map(connected(hass, config).map((d) => [d.mac, d]));
  const stale = new Set(a.stale_bridges ?? []);
  const row = (entry, state) => {
    const mac = String(entry.mac).toLowerCase();
    const seen = devices.get(mac);
    const label = entry.label || '';
    return { mac, ip: entry.ip, label, bridge: entry.bridge ?? null, state,
      shown: label || seen?.hostname || seen?.vendor || mac };
  };
  return [
    ...(a.reservations ?? []).map((r) => row(r, stale.has(r.bridge) ? 'pending' : 'active')),
    ...(a.legacy ?? []).map((r) => row(r, 'legacy')),
  ].sort(byAddress);
}

/**
 * One bridge's table: every device seen on it, with its fixed address when it has one,
 * then the fixed addresses of devices that are not connected right now. A reservation
 * belongs to its bridge; one the agent cannot place (no bridge) goes where its device is
 * seen, else to the card marked `orphans`, which knows the other cards' device lists.
 *
 * Config: { devices: entity, reservations?: entity, bridge, orphans?: [device entity of the other cards] }
 * Row: { mac, ip, shown, hostname, vendor, label, connected, fixed: null | { ip, state } }
 */
export function deviceRows(hass, config) {
  const seen = (attrs(hass, config.devices).devices ?? []).map((d) => ({
    mac: String(d.mac).toLowerCase(), ip: d.ip, hostname: known(d.hostname), vendor: known(d.vendor),
  }));
  const here = new Set(seen.map((d) => d.mac));
  const elsewhere = new Set(connected(hass, { devices: config.orphans ?? [] }).map((d) => d.mac));
  const fixed = new Map(config.reservations ? rowsOf(hass, { ...config, devices: [config.devices] })
    .filter((r) => (r.bridge ? r.bridge === config.bridge : here.has(r.mac) || (config.orphans && !elsewhere.has(r.mac))))
    .map((r) => [r.mac, r]) : []);
  const rows = seen.map((d) => {
    const r = fixed.get(d.mac);
    return { ...d, label: r?.label ?? '', shown: r?.label || d.hostname || d.vendor || d.mac,
      connected: true, fixed: r ? { ip: r.ip, state: r.state } : null };
  });
  for (const r of fixed.values()) {
    if (here.has(r.mac)) continue;
    rows.push({ mac: r.mac, ip: r.ip, hostname: '', vendor: '', label: r.label, shown: r.shown,
      connected: false, fixed: { ip: r.ip, state: r.state } });
  }
  return rows.sort(byAddress);
}

/** The label a new fixed address suggests for a device: its name as the network sees it. */
export const suggestedLabel = (row) => row.label || row.hostname || row.vendor || '';

/** The files of the reservations directory the agent leaves alone, or '' when there are none. */
export function foreignText(t, hass, config) {
  const files = attrs(hass, config.reservations).foreign ?? [];
  return files.length ? t('reservation.foreign', { files: files.join(', ') }) : '';
}

/** Why nothing can be changed from this card, said before anything is typed; '' when it can. */
export function lockNotice(t, hass) {
  if (!isAdmin(hass)) return t('admin.adminOnly');
  return hasActions(hass) ? '' : t('admin.noIntegration');
}

/** The reserve_address data: the label as the person meant it, without surrounding spaces, and none when empty. */
export function reservePayload({ mac, ip, label }) {
  const trimmed = label.trim();
  return { mac, ip, ...(trimmed && { label: trimmed }) };
}

/** What the agent did, when the device does not take its address at once; '' otherwise. */
export function outcomeText(t, result) {
  if (!result?.moves_at_renewal) return '';
  return t('reservation.moves', { name: result.label || result.mac, ip: result.ip });
}

/** The agent's refusal in the user's language: DHCP reasons here, the rest as the other cards word it. */
export function failureText(t, failure) {
  if (DHCP_REFUSALS.has(failure.failed)) return t('admin.dhcp.failed', { reason: t(`admin.dhcp.${failure.failed}`) });
  return adminFailureText(t, failure);
}
