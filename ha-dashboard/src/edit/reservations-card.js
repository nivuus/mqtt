// Fixed DHCP addresses of the home networks: the reservations the agent lists,
// each with Edit and Remove, then a "Fix an address" form that offers the
// devices connected right now.
//
// Changes go through the admin-only actions of the `nivuus_wizard` integration
// (admin-service.js). The agent answers whether the device keeps its current
// address or takes the new one at its next renewal; the card words the answer
// in the user's language. Names and labels are shown as text, as they are: a
// label may be in any script and is never cut or rewritten here.
//
// Config: reservations (the agent's list entity), devices: [entity] (the
// device lists of the bridges that can have fixed addresses, never the guest one)

import { el, button, field, select, STYLE } from './dom.js';
import { makeTranslator, languageOf } from '../i18n/index.js';
import { agentFailure, callAdmin, errorText, failureText as adminFailureText, hasActions, isAdmin } from './admin-service.js';

export const RESERVATIONS_CARD_TYPE = 'custom:nivuus-reservations-card';
const TAG = 'nivuus-reservations-card';

// Same rule as the zone card's; the agent checks again.
const IPV4 = '^((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])$';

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

/** Connected devices that have no reservation yet, by name. */
export function choicesOf(hass, config) {
  const a = attrs(hass, config.reservations);
  const taken = new Set([...(a.reservations ?? []), ...(a.legacy ?? [])].map((r) => String(r.mac).toLowerCase()));
  return connected(hass, config)
    .filter((d) => !taken.has(d.mac))
    .map((d) => ({ mac: d.mac, ip: d.ip, name: d.hostname || d.vendor || d.mac }))
    .sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }))
    .map(({ mac, ip, name }) => ({ mac, ip, text: `${name} — ${ip}` }));
}

/** The MAC and the network of a row: two rows may share a name, never these. */
export function rowDetail(t, row) {
  return [row.mac, ...(row.bridge ? [t.bridge(row.bridge)] : [])].join(' · ');
}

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

function defineCard() {
  class ReservationsCard extends HTMLElement {
    setConfig(config) {
      if (!config.reservations) throw new Error('reservations is required');
      this._config = config;
      this._draft = { mac: '', ip: '', label: '', editing: false };
      this._confirm = null; // MAC of the row awaiting confirmation
      this._sent = false;
      this._signature = undefined;
    }

    set hass(hass) {
      this._hass = hass;
      this._t = makeTranslator(languageOf(hass));
      const c = this._config;
      if (!this._card) this._build();
      const signature = [c.reservations, ...(c.devices ?? [])].map((e) => hass.states[e]?.last_updated ?? '').join('|');
      if (signature !== this._signature) {
        this._signature = signature;
        this._renderList();
        // Only the device list follows the sensors: rebuilding the form would take the focus from a field being typed in.
        if (!this._devField) this._renderAdd();
        else if (!this._draft.editing) this._renderDevices();
      }
    }

    getCardSize() { return 5; }
    getGridOptions() { return { columns: 'full', rows: 'auto' }; }

    get _locked() { return !isAdmin(this._hass) || !hasActions(this._hass); }

    _build() {
      const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>${STYLE} .tag { font-size: var(--ha-font-size-xs, 11px); color: var(--secondary-text-color); } .rules .muted { color: var(--secondary-text-color); }</style>`;
      this._card = el('ha-card');
      this._card.append(el('div', { className: 'header' }, [el('ha-icon', { icon: 'mdi:ip-network-outline' }),
        el('h2', { textContent: this._t('reservation.title') })]));
      this._sub = el('div', { className: 'sub' });
      this._list = el('div', { className: 'body' });
      this._add = el('div', { className: 'add' });
      this._status = el('div');
      this._card.append(this._sub, this._list, this._add, this._status);
      root.append(this._card);
    }

    _renderList() {
      const t = this._t;
      const hostsdir = attrs(this._hass, this._config.reservations).hostsdir_configured;
      const foreign = foreignText(t, this._hass, this._config);
      const lock = lockNotice(t, this._hass);
      this._sub.replaceChildren(
        ...(hostsdir === false ? [el('div', { textContent: t('reservation.notConfigured') })] : []),
        ...(foreign ? [el('div', { textContent: foreign })] : []),
        ...(lock ? [el('div', { className: 'status error', role: 'status', textContent: lock })] : []),
      );
      const rows = rowsOf(this._hass, this._config);
      this._list.replaceChildren(el('ul', { className: 'rules' }, rows.length
        ? rows.map((r) => this._line(r))
        : [el('li', { className: 'none', textContent: t('reservation.none') })]));
    }

    _line(r) {
      const t = this._t;
      if (this._confirm === r.mac) {
        return el('li', { className: 'confirm' }, [
          el('span', { className: 'text', textContent: t('reservation.confirmRemove', { name: r.shown }) }),
          button(t('form.cancel'), () => { this._confirm = null; this._renderList(); }),
          button(t('reservation.remove'), () => this._release(r), { kind: 'danger filled', iconName: 'mdi:delete', disabled: this._locked || this._sent }),
        ]);
      }
      const readOnly = r.state !== 'active';
      return el('li', {}, [
        el('span', { className: 'text' }, [el('span', { textContent: r.shown }), ' ',
          el('code', { className: 'muted', textContent: r.ip }), ' ',
          el('span', { className: 'tag', textContent: rowDetail(t, r) }),
          ...(readOnly ? [' ', el('span', { className: 'chip', textContent: t(`reservation.${r.state}`) })] : [])]),
        ...(readOnly ? [] : [
          button('', () => this._edit(r), { kind: 'iconic', iconName: 'mdi:pencil-outline', title: t('reservation.edit'), disabled: this._locked || this._sent }),
          button('', () => { this._confirm = r.mac; this._renderList(); }, { kind: 'iconic danger', iconName: 'mdi:delete-outline', title: t('reservation.remove'), disabled: this._locked || this._sent }),
        ]),
      ]);
    }

    _edit(r) {
      this._draft = { mac: r.mac, ip: r.ip, label: r.label, editing: true, shown: r.shown };
      this._renderAdd();
    }

    _renderAdd() {
      const t = this._t;
      const d = this._draft;
      const ip = el('input', { pattern: IPV4, required: true, spellcheck: false, autocomplete: 'off', placeholder: '192.168.1.10' });
      const label = el('input', { spellcheck: false, autocomplete: 'off' });
      this._ipInput = ip;
      this._labelInput = label;
      this._inputs = [ip];
      ip.addEventListener('input', () => { this._draft.ip = ip.value; this._refreshAdd(); });
      label.addEventListener('input', () => { this._draft.label = label.value; });
      this._addBtn = button(t('reservation.save'), () => this._reserve(), { kind: 'primary', iconName: 'mdi:ip-network' });
      this._devField = field(t('reservation.device'), el('span'));
      this._add.replaceChildren(
        el('h3', { textContent: t('reservation.add') }),
        el('div', { className: 'fields' }, [this._devField, field(t('reservation.address'), ip), field(t('reservation.label'), label)]),
        el('div', { className: 'actions', style: 'padding: 0' }, [el('span', { className: 'spacer' }),
          ...(d.editing ? [button(t('form.cancel'), () => { this._draft = { mac: '', ip: '', label: '', editing: false }; this._renderAdd(); })] : []),
          this._addBtn]),
      );
      this._renderDevices(d.editing);
      ip.value = this._draft.ip;
      label.value = this._draft.label;
      this._refreshAdd();
    }

    /** Replaces the device list alone; the address and label fields change only when the chosen device left. */
    _renderDevices(editing = this._draft.editing) {
      const d = this._draft;
      const choices = editing ? [{ mac: d.mac, ip: d.ip, text: `${d.shown} — ${d.ip}` }] : choicesOf(this._hass, this._config);
      if (!choices.some((c) => c.mac === d.mac)) {
        this._draft = { mac: '', ip: '', label: '', editing: false };
        this._pick(choices[0]);
        this._ipInput.value = this._draft.ip;
        this._labelInput.value = this._draft.label;
      }
      const dev = select(choices.map((c) => ({ value: c.mac, label: c.text })), this._draft.mac);
      dev.disabled = editing;
      dev.addEventListener('change', () => {
        this._pick(choices.find((c) => c.mac === dev.value));
        this._ipInput.value = this._draft.ip;
        this._labelInput.value = this._draft.label;
        this._refreshAdd();
      });
      const next = field(this._t('reservation.device'), dev);
      this._devField.replaceWith(next);
      this._devField = next;
      this._refreshAdd();
    }

    /** Selects a device: its address and a name for it become the form's suggestion. */
    _pick(choice) {
      if (!choice) return;
      const seen = connected(this._hass, this._config).find((x) => x.mac === choice.mac);
      this._draft = { mac: choice.mac, ip: choice.ip, label: seen?.hostname || seen?.vendor || '', editing: false };
    }

    _refreshAdd() {
      this._addBtn.disabled = this._locked || this._sent || !this._draft.mac || !this._inputs.every((i) => i.value && i.checkValidity());
    }

    _reserve() {
      const { mac, ip, label } = this._draft;
      return this._send('reserve_address', reservePayload({ mac, ip, label }), 'add');
    }

    _release(r) {
      this._confirm = null;
      return this._send('release_address', { mac: r.mac }, 'remove');
    }

    async _send(service, data, op) {
      const t = this._t;
      if (!isAdmin(this._hass)) {
        this._show('error', t('admin.adminOnly'));
        return;
      }
      this._sent = true;
      this._show('pending', t('form.working'));
      this._refreshAdd();
      this._renderList();
      try {
        const result = await callAdmin(this._hass, service, data);
        this._show('ok', (op === 'add' && outcomeText(t, result)) || t(`reservation.done.${op}`));
        this._draft = { mac: '', ip: '', label: '', editing: false };
      } catch (err) {
        const failure = agentFailure(err);
        this._show('error', failure ? failureText(t, failure) : errorText(t, this._hass, err));
      }
      this._sent = false;
      this._renderList();
      this._renderAdd();
    }

    _show(kind, text) {
      this._status.replaceChildren(el('div', { className: `status ${kind}`, role: 'status', textContent: text }));
    }
  }

  if (!customElements.get(TAG)) customElements.define(TAG, ReservationsCard);
}

if (globalThis.customElements) defineCard();
