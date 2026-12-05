// "Wi-Fi": one line per network, which opens into its edit form, an "Add a
// network" line that opens into the add form, the 5 GHz radio, then the
// access point.
//
// Values stay in the form until Save (or Add), which calls an admin-only
// action of the nivuus_wizard integration. The confirmations say what that
// costs the clients, as the agent documents it.
//
// Hidden, isolation and bands are read from the network's status attributes
// and the radio's channels from its sensor (both read-only: Home Assistant may
// not publish on the agent's Wi-Fi topics). Each is shown only when the agent
// publishes it AND the integration's action declares it, so a dashboard ahead
// of either never sends a field that would be refused.

import { list, row, formCard, section, view } from '../cards.js';
import { reloadWifiRow, restartRow } from './host-actions.js';

export function wifi(m, t, offers) {
  const w = m.wifi;
  const hostapd = m.services.find((s) => s.name === 'hostapd');
  return view('wifi', t('view.wifi'), [
    section([...w.networks.map((n) => edit(n, t, offers)), addNetwork(w, t)], { column_span: 2 }),
    section([
      radio(w.radio, t, offers),
      list(t('section.accessPoint'), 'mdi:access-point', [
        row(hostapd?.status, t('name.hostapd')),
        row(w.summary, t('name.networks')),
        row(w.lastAction, t('name.lastAction')),
        reloadWifiRow(w, t, offers),
        restartRow(hostapd, t, offers, t('action.restartHostapd'), t('confirm.wifiRestart')),
      ]),
    ].filter(Boolean), { column_span: 2 }),
  ], { max_columns: 2 });
}

/** The settings read from a network's status attributes, each as a choice of what it means. */
function settings(n, t, offers) {
  const has = (field) => offers('update_wifi_network', field);
  const choice = (attribute, label, choices) => ({ entity: n.status, attribute, key: attribute, label, choices });
  return [
    has('hidden') && choice('hidden', t('name.broadcast'), [
      { key: 'shown', label: t('choice.broadcast'), value: false },
      { key: 'hidden', label: t('choice.hidden'), value: true },
    ]),
    has('isolated') && choice('isolated', t('name.isolation'), [
      { key: 'reachable', label: t('choice.reachable'), value: false },
      { key: 'isolated', label: t('choice.isolated'), value: true },
    ]),
    // A radio's main network never leaves its radio: no choice is offered for it.
    has('bands') && n.main === false && choice('bands', t('name.bands'), [
      { key: 'both', label: t('choice.bands.both'), value: ['2.4', '5'] },
      { key: '24', label: t('choice.bands.24'), value: ['2.4'] },
      { key: '5', label: t('choice.bands.5'), value: ['5'] },
    ]),
  ].filter(Boolean);
}

/** A network: its line reads network · security · state, and opens into the form. */
function edit(n, t, offers) {
  return formCard(n.label ?? t('name.network', { n: n.n }), 'mdi:wifi', {
    mode: 'edit',
    collapsed: {
      summary: [n.bridge ? { text: t.bridge(n.bridge) } : null, n.security, n.status,
        { entity: n.status, attribute: 'hidden', when: true, text: t('summary.hidden') }].filter(Boolean),
      open: t('action.edit'),
    },
    fields: [
      { entity: n.ssid, key: 'new_ssid', label: t('name.ssid'), required: true },
      { entity: n.password, key: 'password', omitEmpty: true, label: t('name.password') },
      { entity: n.security, key: 'security', label: t('name.security') },
      ...settings(n, t, offers),
    ],
    // The network is named by its SSID as it is when the action runs, not when the view was built.
    submit: { service: 'update_wifi_network', dataFrom: { ssid: n.ssid }, done: 'admin.done.update_wifi_network',
      label: t('action.save'), icon: 'mdi:content-save', confirm: t('confirm.wifiApply') },
    remove: { service: 'delete_wifi_network', dataFrom: { ssid: n.ssid }, done: 'admin.done.delete_wifi_network',
      label: t('action.delete'), confirm: t('confirm.wifiDelete', { ssid: n.label ?? '' }) },
  });
}

/**
 * The 5 GHz radio: one choice of channel and width among those the radio lists, a radar
 * channel marked as such. Its line reads the channel the radio really uses.
 */
function radio(r, t, offers) {
  if (!r || !offers('set_wifi_radio')) return null;
  const radar = new Set(r.radar);
  const label = (o) => {
    const [channel, width] = o.split('/');
    const text = t('radio.option', { channel, width });
    return radar.has(o) ? t('radio.radar', { option: text }) : text;
  };
  const [channel, width] = String(r.setting ?? '').split('/');
  return formCard(t('section.radio5'), 'mdi:access-point', {
    mode: 'edit',
    hint: t('help.wifiRadio', { s: r.listen }),
    collapsed: { summary: channel ? [{ text: t('radio.live', { channel, width }) }] : [], open: t('action.edit') },
    fields: [{
      entity: r.entity, attribute: 'configured', key: 'setting', spread: true, label: t('name.channelWidth'),
      choices: r.options.map((o) => {
        const [c, wd] = o.split('/').map(Number);
        return { key: o, label: label(o), value: { channel: c, width: wd }, is: o };
      }),
    }],
    submit: { service: 'set_wifi_radio', data: { band: '5' }, done: 'admin.done.set_wifi_radio',
      label: t('action.save'), icon: 'mdi:content-save', confirm: t('confirm.wifiRadio') },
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
