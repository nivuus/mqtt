// An edit form bound to the agent's input entities (text and select), in the
// style of Home Assistant's settings dialogs: labelled fields, Cancel / Save,
// a Delete on the left, and the confirmation inline in the card.
//
// Values stay in the card until the person saves. The entities are read, never
// written: they give each field its current value and a select its options.
// Saving calls the admin-only actions of the `nivuus_wizard` integration
// (admin-service.js): Home Assistant checks that the user is an administrator,
// the agent applies the change and answers, and the card words the answer. A
// user who is not an administrator sees the form disabled and is told why.
//
// Config:
//   title, icon
//   mode: 'edit' (Save enabled once a field changed) | 'add' (enabled once required fields are filled)
//   fields: [{ entity, label, key, required?, optionLabels?, always?, omitEmpty?, service?, attribute?, choices? }]
//           text.* -> input (password masked), select.* -> select; `key` names the value in the action's data;
//           `attribute` + `choices: [{ key, label, value }]`: a select read from an attribute of a read-only
//           entity; the choice whose value equals the attribute is current, and its `value` is sent;
//           the field is shown only while the attribute is published; a choice's `is` is what the
//           attribute holds for it when that is not its `value`; `spread: true` merges the value (an object)
//           into the action's data instead of putting it under `key`;
//           `service: { name, data }` gives a field its own action (one call per changed field)
//   submit: { service?, data?, dataFrom?, label, icon?, confirm?, done }   see plannedCalls(); `done`: i18n key of the success text
//   remove?: { service, data?, dataFrom?, label, confirm, done }           destructive action, always confirmed
//   extra?: [{ entity, label, icon?, confirm? }]  button entities that change nothing (e.g. "Test connection")
//   status?: entity                               the agent's last-action sensor, shown after an `extra` press
//   info?: [{ entity, label }]                    read-only lines above the fields (live states)
//   hint?: text                                   one line under the title
//   collapsed?: { summary: [entity | {text} | {entity, attribute, when, text}], open } the form starts closed: the title line carries a
//                                                 summary and a button `open` that shows the fields

import { el, button, field, select, STYLE } from './dom.js';
import { makeTranslator, languageOf } from '../i18n/index.js';
import { actionData, callAdmin, choiceOf, errorText, fieldId, isAdmin, plannedCalls } from './admin-service.js';

export const FORM_CARD_TYPE = 'custom:nivuus-form-card';
const TAG = 'nivuus-form-card';
const EMPTY = new Set(['unknown', 'unavailable']);

/** The success text of an action; `.restarted` / `.inactive` when the agent says which. */
export function doneKey(done, result) {
  return typeof result?.restarted === 'boolean' ? `${done}.${result.restarted ? 'restarted' : 'inactive'}` : done;
}

function defineCard() {
  class FormCard extends HTMLElement {
    setConfig(config) {
      if (!Array.isArray(config.fields) || !config.submit) throw new Error('fields and submit are required');
      if (!config.submit.service && !config.fields.some((f) => f.service)) throw new Error('submit.service or a field service is required');
      this._config = config;
      this._values = {};
      this._dirty = new Set();
      this._confirm = null; // the action awaiting confirmation
      this._busy = false;
      this._outcome = null; // { kind: 'ok' | 'error' | 'pending', text }
      this._built = false;
    }

    set hass(hass) {
      this._hass = hass;
      this._t = makeTranslator(languageOf(hass));
      if (!this._built) return this._render();
      // Fields the person has not touched follow the system; touched ones keep their text.
      for (const f of this._config.fields) {
        const id = fieldId(f);
        if (this._dirty.has(id)) continue;
        const input = this._inputs[id];
        const value = this._fieldValue(f);
        if (input && input.value !== value) input.value = value;
        this._values[id] = value;
      }
      this._refreshInfo();
      this._refreshStatus();
      this._refreshButtons();
    }

    getCardSize() { return 2 + this._config.fields.length; }
    getGridOptions() { return { columns: 'full', rows: 'auto' }; }

    /** A field's current value: a choice's key for an attribute field, else the entity's state. */
    _fieldValue(f) {
      if (f.choices) return choiceOf(f, this._hass.states[f.entity]?.attributes);
      return this._stateValue(f.entity);
    }

    /** Shown when its entity exists and, for an attribute field, when the agent publishes it. */
    _present(f) {
      const s = this._hass.states[f.entity];
      return Boolean(s && (!f.attribute || s.attributes[f.attribute] !== undefined));
    }

    _stateValue(entity) {
      const s = this._hass.states[entity]?.state;
      return s === undefined || EMPTY.has(s) ? '' : s;
    }

    _render() {
      const { title, icon: iconName, fields, collapsed, hint } = this._config;
      const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>${STYLE}</style>`;
      this._inputs = {};
      this._submitBtn = null;
      this._statusNode = null;
      const card = el('ha-card');
      const closed = collapsed && !this._open && !this._confirm && !this._outcome;
      if (title) {
        this._summary = collapsed ? el('span', { className: 'summary' }) : null;
        card.append(el('div', { className: 'header' }, [iconName && el('ha-icon', { icon: iconName }),
          el('h2', { textContent: title }), this._summary,
          closed ? button(collapsed.open, () => { this._open = true; this._render(); }, { iconName: 'mdi:chevron-down' }) : null]));
      }
      if (hint) card.append(el('div', { className: 'sub', textContent: hint }));
      this._info = el('div', { className: 'info' });
      card.append(this._info);
      this._built = true;
      if (closed) {
        root.append(card);
        this._refreshInfo();
        return;
      }
      const grid = el('div', { className: 'fields' });
      for (const f of fields) {
        if (!this._present(f)) continue;
        if (!(fieldId(f) in this._values)) this._values[fieldId(f)] = this._fieldValue(f);
        grid.append(field(f.label, this._control(f)));
      }
      card.append(el('div', { className: 'body' }, grid));
      // Said before anything is typed; Home Assistant refuses the action in any case.
      if (!isAdmin(this._hass)) card.append(el('div', { className: 'status error', role: 'status', textContent: this._t('admin.adminOnly') }));
      card.append(this._confirm ? this._confirmBar() : this._actions());
      this._statusNode = el('div');
      card.append(this._statusNode);
      root.append(card);
      this._refreshInfo();
      this._refreshStatus();
      this._refreshButtons();
    }

    _control(f) {
      const s = this._hass.states[f.entity];
      const id = fieldId(f);
      const value = this._values[id];
      let control;
      if (f.choices) {
        control = select(f.choices.map((c) => ({ value: c.key, label: c.label })), value);
        control.addEventListener('change', () => this._edit(f, control.value));
      } else if (f.entity.startsWith('select.')) {
        control = select((s.attributes.options ?? []).map((o) => ({ value: o, label: f.optionLabels?.[o] ?? this._hass.formatEntityState?.(s, o) ?? o })), value);
        control.addEventListener('change', () => this._edit(f, control.value));
      } else {
        const a = s.attributes;
        control = el('input', { type: a.mode === 'password' ? 'password' : 'text', value, required: !!f.required, spellcheck: false, placeholder: ' ',
          ...(a.max && { maxLength: a.max }), ...(a.pattern && { pattern: a.pattern }), autocomplete: 'off' });
        control.addEventListener('input', () => this._edit(f, control.value));
        if (a.mode === 'password') {
          const t = this._t;
          const toggle = button('', () => {
            control.type = control.type === 'password' ? 'text' : 'password';
            toggle.querySelector('ha-icon').icon = control.type === 'password' ? 'mdi:eye' : 'mdi:eye-off';
          }, { kind: 'iconic', iconName: 'mdi:eye', title: t('form.reveal') });
          this._inputs[id] = control;
          return el('div', { className: 'secret' }, [control, toggle]);
        }
      }
      this._inputs[id] = control;
      return control;
    }

    _edit(f, value) {
      const id = fieldId(f);
      this._values[id] = value;
      if (value === this._fieldValue(f)) this._dirty.delete(id);
      else this._dirty.add(id);
      this._outcome = null;
      this._refreshStatus();
      this._refreshButtons();
    }

    _actions() {
      const { submit, remove, extra = [] } = this._config;
      const t = this._t;
      const bar = el('div', { className: 'actions' });
      if (remove?.service) {
        bar.append(button(remove.label, () => this._ask({ ...remove, danger: true }), { kind: 'danger', iconName: 'mdi:delete', disabled: !isAdmin(this._hass) }));
      }
      for (const x of extra) if (this._hass.states[x.entity]) bar.append(button(x.label, () => this._ask(x), { iconName: x.icon }));
      bar.append(el('span', { className: 'spacer' }));
      this._cancelBtn = button(t('form.cancel'), () => this._reset());
      this._submitBtn = button(submit.label, () => this._ask({ ...submit, submit: true }), { kind: 'primary', iconName: submit.icon });
      bar.append(this._cancelBtn, this._submitBtn);
      return bar;
    }

    _confirmBar() {
      const c = this._confirm;
      const t = this._t;
      return el('div', { className: `confirmbar${c.danger ? ' danger' : ''}` }, [
        el('span', { className: 'msg', textContent: c.confirm }),
        button(t('form.cancel'), () => { this._confirm = null; this._render(); }),
        button(c.label, () => this._run(c), { kind: c.danger ? 'danger filled' : 'primary', iconName: c.icon }),
      ]);
    }

    _ready() {
      const { mode = 'edit', fields } = this._config;
      const valid = Object.values(this._inputs).every((i) => i.checkValidity?.() !== false);
      if (mode === 'add') return valid && fields.every((f) => !f.required || this._values[fieldId(f)]);
      return valid && this._dirty.size > 0;
    }

    _refreshButtons() {
      if (!this._submitBtn) return;
      this._submitBtn.disabled = this._busy || !this._ready() || !isAdmin(this._hass);
      // A form that opens from its line can always be closed again.
      this._cancelBtn.hidden = this._dirty.size === 0 && !this._config.collapsed;
    }

    _ask(action) {
      if (action.submit && !this._ready()) return;
      if (!action.confirm) return this._run(action);
      this._confirm = action;
      this._render();
    }

    _reset() {
      this._dirty.clear();
      for (const f of this._config.fields) this._values[fieldId(f)] = this._fieldValue(f);
      this._outcome = null;
      // Cancel on a form that starts closed closes it again.
      this._open = false;
      this._render();
    }

    /** The read-only lines and the closed form's summary, from the live states. */
    _refreshInfo() {
      if (!this._info) return;
      const text = (entity) => {
        const s = this._hass.states[entity];
        return s ? this._hass.formatEntityState?.(s) ?? s.state : '—';
      };
      this._info.replaceChildren(...(this._config.info ?? []).filter((i) => this._hass.states[i.entity])
        .map((i) => el('div', { className: 'line' }, [el('span', { textContent: i.label }), el('span', { className: 'value', textContent: text(i.entity) })])));
      if (this._summary) {
        this._summary.textContent = this._config.collapsed.summary
          .map((x) => {
            if (typeof x === 'string') return this._hass.states[x] ? text(x) : '';
            // { entity, attribute, when, text }: the text while the attribute holds `when`.
            if (x?.attribute) return this._hass.states[x.entity]?.attributes[x.attribute] === x.when ? x.text : '';
            return x?.text ?? '';
          }).filter(Boolean).join(' · ');
      }
    }

    async _run(action) {
      const t = this._t;
      this._confirm = null;
      this._busy = true;
      this._outcome = { kind: 'pending', text: t('form.working') };
      this._render();
      const stateOf = (entity) => this._stateValue(entity);
      try {
        if (action.entity) {
          // An `extra` button: the agent reports on its last-action sensor.
          this._statusBefore = this._hass.states[this._config.status]?.last_updated;
          await this._hass.callService('button', 'press', { entity_id: action.entity });
          this._outcome = { kind: 'pending', text: t('form.sent') };
        } else {
          const present = { ...this._config, fields: this._config.fields.filter((f) => this._present(f)) };
          const calls = action.submit
            ? plannedCalls(present, this._values, this._dirty, stateOf)
            : [{ service: action.service, data: actionData(action, stateOf) }];
          let result = {};
          for (const call of calls) result = await callAdmin(this._hass, call.service, call.data);
          this._dirty.clear();
          for (const f of this._config.fields) this._values[fieldId(f)] = this._fieldValue(f);
          this._outcome = { kind: 'ok', text: t(doneKey(action.done, result)) };
        }
      } catch (err) {
        this._outcome = { kind: 'error', text: errorText(t, this._hass, err) };
      }
      this._busy = false;
      this._render();
    }

    /** After a press, the agent's own report replaces "sent" as soon as it changes. */
    _refreshStatus() {
      if (!this._statusNode) return;
      const status = this._hass.states[this._config.status];
      if (this._outcome?.kind === 'pending' && this._statusBefore !== undefined && status && status.last_updated !== this._statusBefore) {
        const text = this._hass.formatEntityState?.(status) ?? status.state;
        // The agent's report is free text: shown as it is, never classified by its words.
        this._outcome = { kind: 'report', text };
        this._statusBefore = undefined;
      }
      this._statusNode.replaceChildren(...(this._outcome
        ? [el('div', { className: `status ${this._outcome.kind}`, role: 'status', textContent: this._outcome.text })] : []));
    }
  }

  if (!customElements.get(TAG)) customElements.define(TAG, FormCard);
}

if (globalThis.customElements) defineCard();
