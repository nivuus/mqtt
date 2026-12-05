// "Wi-Fi": one line per network, which opens into its edit form, an "Add a
// network" line that opens into the add form, then the access point.
//
// Values stay in the form until Save (or Add), which calls an admin-only
// action of the nivuus_wizard integration. The confirmations say what that
// costs the clients, as the agent documents it.

import { list, row, formCard, section, view } from '../cards.js';
import { reloadWifiRow, restartRow } from './host-actions.js';

export function wifi(m, t, offers) {
  const w = m.wifi;
  const hostapd = m.services.find((s) => s.name === 'hostapd');
  return view('wifi', t('view.wifi'), [
    section([...w.networks.map((n) => edit(n, t)), addNetwork(w, t)], { column_span: 2 }),
    section([
      list(t('section.accessPoint'), 'mdi:access-point', [
        row(hostapd?.status, t('name.hostapd')),
        row(w.summary, t('name.networks')),
        row(w.lastAction, t('name.lastAction')),
        reloadWifiRow(w, t, offers),
        restartRow(hostapd, t, offers, t('action.restartHostapd'), t('confirm.wifiRestart')),
      ]),
    ], { column_span: 2 }),
  ], { max_columns: 2 });
}

/** A network: its line reads network · security · state, and opens into the form. */
function edit(n, t) {
  return formCard(n.label ?? t('name.network', { n: n.n }), 'mdi:wifi', {
    mode: 'edit',
    collapsed: {
      summary: [n.bridge ? { text: t.bridge(n.bridge) } : null, n.security, n.status].filter(Boolean),
      open: t('action.edit'),
    },
    fields: [
      { entity: n.ssid, key: 'new_ssid', label: t('name.ssid'), required: true },
      { entity: n.password, key: 'password', omitEmpty: true, label: t('name.password') },
      { entity: n.security, key: 'security', label: t('name.security') },
    ],
    // The network is named by its SSID as it is when the action runs, not when the view was built.
    submit: { service: 'update_wifi_network', dataFrom: { ssid: n.ssid }, done: 'admin.done.update_wifi_network',
      label: t('action.save'), icon: 'mdi:content-save', confirm: t('confirm.wifiApply') },
    remove: { service: 'delete_wifi_network', dataFrom: { ssid: n.ssid }, done: 'admin.done.delete_wifi_network',
      label: t('action.delete'), confirm: t('confirm.wifiDelete', { ssid: n.label ?? '' }) },
  });
}

function addNetwork(w, t) {
  const f = w.newNetwork;
  return formCard(t('section.addNetwork'), 'mdi:wifi-plus', {
    mode: 'add',
    collapsed: { summary: [], open: t('action.add') },
    fields: [
      { entity: f.ssid, key: 'ssid', label: t('name.ssid'), required: true },
      { entity: f.password, key: 'password', omitEmpty: true, label: t('name.password') },
      { entity: f.security, key: 'security', label: t('name.security') },
      { entity: f.bridge, key: 'bridge', omitEmpty: true, label: t('name.bridge'),
        optionLabels: Object.fromEntries((w.bridgeOptions ?? []).map((b) => [b, t.bridge(b)])) },
    ],
    submit: { service: 'create_wifi_network', done: 'admin.done.create_wifi_network',
      label: t('action.add'), icon: 'mdi:plus', confirm: t('confirm.wifiAdd') },
  });
}
