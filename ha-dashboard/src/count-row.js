// An entities-card row that counts, live, how many of a list of entities are in
// a state ("Updates · 7 pending") and opens another page when tapped. No stock
// row counts entities, and the view is generated once when it is opened: a
// count fixed at that moment would go stale.
//
// Config: type: 'custom:nivuus-count-row', name, icon, entities: [id], state,
//         text: { some, none } (`some` reads `{n}`), tap_action

export const COUNT_ROW_TYPE = 'custom:nivuus-count-row';
const TAG = 'nivuus-count-row';

/** How many of `entities` are in `state` right now. */
export const countIn = (states, entities, state) => entities.filter((e) => states[e]?.state === state).length;

const STYLE = `
  :host { display: block; }
  .row { display: flex; align-items: center; gap: 16px; min-height: 40px; cursor: pointer; }
  ha-icon { flex: none; width: 40px; display: flex; justify-content: center; color: var(--state-icon-color, var(--paper-item-icon-color)); }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .value { color: var(--primary-text-color); white-space: nowrap; }
  .value.some { color: var(--warning-color, #ffa600); font-weight: var(--ha-font-weight-medium, 500); }
`;

function defineRow() {
  class CountRow extends HTMLElement {
    setConfig(config) {
      if (!Array.isArray(config.entities)) throw new Error('entities is required');
      this._config = config;
    }

    set hass(hass) {
      const c = this._config;
      const n = countIn(hass.states, c.entities, c.state);
      if (n === this._n && this._root) return;
      this._n = n;
      this._root = this._root ?? this.attachShadow({ mode: 'open' });
      this._root.innerHTML = `<style>${STYLE}</style>`;
      const row = Object.assign(document.createElement('div'), { className: 'row', role: 'button', tabIndex: 0 });
      row.append(Object.assign(document.createElement('ha-icon'), { icon: c.icon }),
        Object.assign(document.createElement('span'), { className: 'name', textContent: c.name }),
        Object.assign(document.createElement('span'), {
          className: `value${n ? ' some' : ''}`, textContent: n ? c.text.some.replace('{n}', String(n)) : c.text.none,
        }));
      const go = () => this.dispatchEvent(new CustomEvent('hass-action', {
        detail: { config: { tap_action: c.tap_action }, action: 'tap' }, bubbles: true, composed: true,
      }));
      row.addEventListener('click', go);
      row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); } });
      this._root.append(row);
    }
  }

  if (!customElements.get(TAG)) customElements.define(TAG, CountRow);
}

if (globalThis.customElements) defineRow();
