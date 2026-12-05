// The devices of one network, as a table: name, address, MAC, vendor and, on
// the networks that can have them, the fixed address of each device with
// Fix / Edit / Release on its own line. Fixed addresses of devices that are
// away stay listed. The guest network has no fixed addresses: its card is
// built without the reservations entity, so it offers none.
//
// Changes go through the admin-only actions of the `nivuus_wizard` integration
// (admin-service.js); the agent answers whether the device keeps its current
// address or takes the new one at its next renewal, and the card words it.
// Rows are rebuilt when the sensors change, except while a line is being
// edited: the fields keep their text and focus.
//
// Config: title, bridge, devices (entity), reservations? (entity), orphans?

import { el, button, STYLE as EDIT_STYLE } from './dom.js';
import { STYLE as TABLE_STYLE } from '../table-format.js';
import { makeTranslator, languageOf } from '../i18n/index.js';
import { agentFailure, callAdmin, errorText, isAdmin, hasActions } from './admin-service.js';
import { IPV4, deviceRows, suggestedLabel, foreignText, lockNotice, reservePayload, outcomeText, failureText } from './reservations.js';

export const DEVICES_CARD_TYPE = 'custom:nivuus-devices-card';
const TAG = 'nivuus-devices-card';

const STYLE = `${TABLE_STYLE}${EDIT_STYLE}
  td code { font-family: var(--ha-font-family-code, monospace); font-size: var(--ha-font-size-s, 12px); }
  td.actions { white-space: nowrap; text-align: end; padding: 4px 8px; }
  /* On a narrow screen the table scrolls sideways; the actions stay in view at its end. */
  td.actions, th.actions { position: sticky; inset-inline-end: 0; background: var(--ha-card-background, var(--card-background-color, #fff)); }
  tr.away td:not(.actions) { color: var(--secondary-text-color); }
  tr.editing td, tr.confirm td { background: var(--secondary-background-color); }
  tr.confirm td { background: color-mix(in srgb, var(--error-color, #db4437) 8%, transparent); }
  .editor { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
  .editor .field { flex: 1 1 160px; }
  .chip { margin-inline-start: 6px; }
  .notes { padding: 0 16px 8px; display: grid; gap: 6px; color: var(--secondary-text-color); font-size: var(--ha-font-size-s, 12px); }
  .notes .status { margin: 0; }
`;

function defineCard() {
  class DevicesCard extends HTMLElement {
    setConfig(config) {
      if (!config.devices) throw new Error('devices is required');
      this._config = config;
      this._edit = null; // { mac, ip, label } of the line being edited
      this._confirm = null; // MAC awaiting release
      this._sent = false;
      this._signature = undefined;
    }

    set hass(hass) {
      this._hass = hass;
      this._t = makeTranslator(languageOf(hass));
      const c = this._config;
      const signature = [c.devices, c.reservations].map((e) => hass.states[e]?.last_updated ?? '').join('|');
      if (signature === this._signature) return;
      this._signature = signature;
      // A line being edited keeps its fields; the table catches up when it closes.
      if (!this._edit) this._render();
    }

    getCardSize() { return 4; }
    getGridOptions() { return { columns: 'full', rows: 'auto' }; }

    get _fixable() { return Boolean(this._config.reservations && this._hass.states[this._config.reservations]); }
    get _locked() { return !isAdmin(this._hass) || !hasActions(this._hass) || this._sent; }

    _render() {
      const t = this._t;
      const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>${STYLE}</style>`;
      const card = el('ha-card');
      card.append(el('div', { className: 'header' }, [el('ha-icon', { icon: 'mdi:devices' }), el('h2', { textContent: this._config.title })]));
      // The notes concern every network: said once, on the card that takes the unplaced addresses.
      if (this._fixable && this._config.orphans) card.append(this._notes());
      const rows = deviceRows(this._hass, this._config);
      if (!rows.length) {
        card.append(el('div', { className: 'empty', textContent: t('empty.devices') }));
      } else {
        const table = el('table');
        const head = table.createTHead().insertRow();
        for (const label of this._columns()) head.append(el('th', { textContent: label, className: label ? '' : 'actions' }));
        const body = table.createTBody();
        for (const r of rows) body.append(this._row(r));
        card.append(el('div', { className: 'scroll' }, table));
      }
      this._status = el('div');
      if (this._outcome) this._status.append(el('div', { className: `status ${this._outcome.kind}`, role: 'status', textContent: this._outcome.text }));
      card.append(this._status);
      root.append(card);
    }

    _columns() {
      const t = this._t;
      return [t('col.name'), t('col.ip'), t('col.mac'), t('col.vendor'), ...(this._fixable ? [t('col.fixed'), ''] : [])];
    }

    /** Why nothing can change, the files left alone, a missing dnsmasq setting. */
    _notes() {
      const t = this._t;
      const a = this._hass.states[this._config.reservations]?.attributes ?? {};
      const foreign = foreignText(t, this._hass, this._config);
      const lock = lockNotice(t, this._hass);
      return el('div', { className: 'notes' }, [
        a.hostsdir_configured === false ? el('div', { textContent: t('reservation.notConfigured') }) : null,
        foreign ? el('div', { textContent: foreign }) : null,
        lock ? el('div', { className: 'status error', role: 'status', textContent: lock }) : null,
      ]);
    }

    _row(r) {
      const t = this._t;
      if (this._edit?.mac === r.mac) return this._editor(r);
      if (this._confirm === r.mac) {
        const tr = el('tr', { className: 'confirm' });
        tr.append(el('td', { colSpan: 5, textContent: t('reservation.confirmRemove', { name: r.shown }) }),
          el('td', { className: 'actions' }, [
            button(t('form.cancel'), () => { this._confirm = null; this._render(); }),
            button(t('reservation.remove'), () => this._release(r), { kind: 'danger filled', iconName: 'mdi:delete', disabled: this._locked }),
          ]));
        return tr;
      }
      const tr = el('tr', { className: r.connected ? '' : 'away' });
      tr.append(
        // The name the network gives; the vendor and MAC have their own columns.
        el('td', {}, [r.label || r.hostname || '—', r.connected ? null : el('span', { className: 'chip', textContent: t('reservation.away') })]),
        el('td', { className: 'num', textContent: r.ip }),
        el('td', {}, el('code', { textContent: r.mac })),
        el('td', { textContent: r.vendor || '—' }),
      );
      if (this._fixable) tr.append(this._fixedCell(r), el('td', { className: 'actions' }, this._actions(r)));
      return tr;
    }

    _fixedCell(r) {
      const t = this._t;
      if (!r.fixed) return el('td', { textContent: '' });
      // The device holds another address until its next renewal.
      const text = r.connected && r.fixed.ip !== r.ip ? `✓ ${r.fixed.ip}` : '✓';
      return el('td', {}, [text, r.fixed.state === 'active' ? null : el('span', { className: 'chip', textContent: t(`reservation.${r.fixed.state}`) })]);
    }

    _actions(r) {
      const t = this._t;
      const disabled = this._locked;
      // Legacy entries and those waiting for a restart are read-only, as the agent wants them.
      if (r.fixed && r.fixed.state !== 'active') return [];
      if (!r.fixed) return [button(t('reservation.save'), () => this._open(r, r.ip), { iconName: 'mdi:ip-network', disabled })];
      return [
        button('', () => this._open(r, r.fixed.ip), { kind: 'iconic', iconName: 'mdi:pencil-outline', title: t('reservation.edit'), disabled }),
        button('', () => { this._confirm = r.mac; this._render(); }, { kind: 'iconic danger', iconName: 'mdi:delete-outline', title: t('reservation.remove'), disabled }),
      ];
    }

    _open(r, ip) {
      this._confirm = null;
      this._edit = { mac: r.mac, ip, label: suggestedLabel(r), shown: r.shown };
      this._render();
      this.shadowRoot.querySelector('tr.editing input')?.focus();
    }

    _close() {
      this._edit = null;
      this._render();
    }

    /** The line turned into its form: address and label, Cancel and Save. */
    _editor(r) {
      const t = this._t;
      const d = this._edit;
      const ip = el('input', { value: d.ip, pattern: IPV4, required: true, spellcheck: false, autocomplete: 'off', placeholder: '192.168.1.10' });
      const label = el('input', { value: d.label, spellcheck: false, autocomplete: 'off' });
      const save = button(t('reservation.save'), () => this._reserve(), { kind: 'primary', iconName: 'mdi:ip-network' });
      const refresh = () => { save.disabled = this._locked || !(ip.value && ip.checkValidity()); };
      ip.addEventListener('input', () => { d.ip = ip.value; refresh(); });
      label.addEventListener('input', () => { d.label = label.value; });
      refresh();
      const tr = el('tr', { className: 'editing' });
      tr.append(el('td', { colSpan: this._columns().length }, el('div', { className: 'editor' }, [
        el('strong', { textContent: r.shown }),
        el('label', { className: 'field' }, [el('span', { className: 'label', textContent: t('reservation.address') }), ip]),
        el('label', { className: 'field' }, [el('span', { className: 'label', textContent: t('reservation.label') }), label]),
        button(t('form.cancel'), () => this._close()),
        save,
      ])));
      return tr;
    }

    _reserve() {
      const { mac, ip, label } = this._edit;
      return this._send('reserve_address', reservePayload({ mac, ip, label }), 'add');
    }

    _release(r) {
      this._confirm = null;
      return this._send('release_address', { mac: r.mac }, 'remove');
    }

    async _send(service, data, op) {
      const t = this._t;
      if (!isAdmin(this._hass)) {
        this._outcome = { kind: 'error', text: t('admin.adminOnly') };
        return this._render();
      }
      this._sent = true;
      this._outcome = { kind: 'pending', text: t('form.working') };
      this._render();
      try {
        const result = await callAdmin(this._hass, service, data);
        this._outcome = { kind: 'ok', text: (op === 'add' && outcomeText(t, result)) || t(`reservation.done.${op}`) };
        this._edit = null;
      } catch (err) {
        const failure = agentFailure(err);
        this._outcome = { kind: 'error', text: failure ? failureText(t, failure) : errorText(t, this._hass, err) };
      }
      this._sent = false;
      this._render();
    }
  }

  if (!customElements.get(TAG)) customElements.define(TAG, DevicesCard);
}

if (globalThis.customElements) defineCard();
