// Builders for Lovelace card configs: stock Home Assistant cards, plus the
// custom table (table-card.js), core grid (cpu-cores-card.js) and edit cards
// (edit/form-card.js, edit/zone-card.js).

import { DOMAIN as ADMIN_DOMAIN } from './edit/admin-service.js';

/** A tile, or null when the entity does not exist on this host. */
export function tile(entity, opts = {}) {
  if (!entity) return null;
  return { type: 'tile', entity, ...opts };
}

export function gaugeTile(entity, opts = {}) {
  const { max = 100, ...rest } = opts;
  return tile(entity, { ...rest, features: [{ type: 'bar-gauge', min: 0, max }] });
}

export function entities(rows, opts = {}) {
  const list = rows.filter(Boolean);
  if (!list.length) return null;
  return { type: 'entities', entities: list, ...opts };
}

export const row = (entity, name, extra = {}) => (entity ? { entity, ...(name && { name }), ...extra } : null);

export function history(ids, opts = {}) {
  const list = ids.filter(Boolean);
  if (!list.length) return null;
  return { type: 'history-graph', hours_to_show: 24, entities: list, grid_options: { columns: 'full' }, ...opts };
}

export const markdown = (content, opts = {}) => ({ type: 'markdown', content, ...opts });

/** A sections-view section; empty cards (missing entities) are dropped. */
export function section(cards, opts = {}) {
  const list = cards.flat().filter(Boolean);
  // A section left with only its heading has nothing to show.
  if (!list.some((c) => c.type !== 'heading')) return null;
  return { type: 'grid', cards: list, ...opts };
}

/** Visibility helpers (card `visibility` conditions). */
export const when = {
  state: (entity, state) => ({ condition: 'state', entity, state }),
  stateNot: (entity, state_not) => ({ condition: 'state', entity, state_not }),
  above: (entity, above) => ({ condition: 'numeric_state', entity, above }),
  below: (entity, below) => ({ condition: 'numeric_state', entity, below }),
  and: (conditions) => ({ condition: 'and', conditions }),
  or: (conditions) => ({ condition: 'or', conditions }),
};

// Views carry no icon on purpose: with eight tabs, Home Assistant would show
// icons only, and nobody reads "shield" as "Firewall" at a glance.
export function view(key, title, sections, extra = {}) {
  return {
    type: 'sections', path: key, title, max_columns: 4,
    sections: sections.filter(Boolean), ...extra,
  };
}

/** Settings-style table (table-card.js); null when it would have no row. */
export function table(title, icon, columns, rows, opts = {}) {
  const list = rows.filter(Boolean);
  if (!list.length && !opts.empty) return null;
  return { type: 'custom:nivuus-table-card', title, icon, columns, rows: list, ...opts };
}

/**
 * The tap action calling `nivuus_wizard.<service>` with `data`, confirmed when `confirm`
 * is set. Those actions are admin-only (edit/admin-service.js): Home Assistant refuses
 * them to anyone else, and shows its own error.
 */
export const adminTap = (service, data, confirm) => ({
  action: 'perform-action', perform_action: `${ADMIN_DOMAIN}.${service}`, data,
  ...(confirm && { confirmation: { text: confirm } }),
});

/** A table row action calling an admin-only action; null when `shown` is false. */
export const adminAction = (shown, label, icon, tap) => (shown ? { label, icon, tap_action: tap } : null);

/** An entities-card row calling an admin-only action; null when `shown` is false. */
export function adminRow(shown, name, icon, actionName, tap, extra = {}) {
  if (!shown) return null;
  return { type: 'button', name, icon, action_name: actionName, tap_action: tap, ...extra };
}

/** Settings-style list: an entities card with a header icon. */
export const list = (title, icon, rows, opts = {}) =>
  entities(rows, { title, icon, state_color: true, grid_options: { columns: 'full' }, ...opts });

/** An entities-card row that presses a button entity, confirmed when `confirm` is set. */
export function buttonRow(entity, name, icon, actionName, confirm) {
  if (!entity) return null;
  return {
    type: 'button', name, icon, action_name: actionName,
    tap_action: {
      action: 'perform-action', perform_action: 'button.press', target: { entity_id: entity },
      ...(confirm && { confirmation: { text: confirm } }),
    },
  };
}

/**
 * An edit form (edit/form-card.js) whose fields read input entities and whose
 * Save calls an admin-only action; null when none of its entities exists on
 * this host.
 */
export function formCard(title, icon, { fields, submit, ...rest }) {
  const present = fields.filter((f) => f.entity);
  if (present.length === 0) return null;
  return { type: 'custom:nivuus-form-card', title, icon, fields: present, submit, grid_options: { columns: 'full' }, ...rest };
}

/** The editor of one firewalld zone (edit/zone-card.js). */
export const zoneCard = (zone) => ({
  type: 'custom:nivuus-zone-card', zone: zone.name, interfaces: zone.interfaces, otherInterfaces: zone.otherInterfaces,
  services: zone.services, ports: zone.ports, forwards: zone.forwards, masquerade: zone.masquerade,
  grid_options: { columns: 'full' },
});

/** The editor of the fixed addresses (edit/reservations-card.js); null when the agent publishes no list. */
export const reservationsCard = (reservations, devices) => (reservations ? {
  type: 'custom:nivuus-reservations-card', reservations, devices: devices.filter(Boolean),
  grid_options: { columns: 'full' },
} : null);
