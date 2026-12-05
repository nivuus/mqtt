// The admin-only actions of the `nivuus_wizard` integration, as the edit cards
// use them (form-card.js, zone-card.js).
//
// The agent also takes these changes as MQTT commands, but Home Assistant is
// one broker client for all its users: a change sent through `mqtt.publish`,
// or through the agent's text, select and button entities, can come from any
// of them. The actions are checked by Home Assistant itself (administrators
// only) and reach the agent over its token WebSocket; the broker no longer
// accepts those commands from Home Assistant.
//
// An action answers the agent's result. A refusal is an error carrying a
// translation key and the agent's codes as placeholders: the cards word it
// from the dashboard's own dictionaries, never from the English message.

export const DOMAIN = 'nivuus_wizard';

/** Runs an action; resolves the agent's result, rejects with Home Assistant's error. */
export async function callAdmin(hass, service, data) {
  const reply = await hass.callWS({ type: 'call_service', domain: DOMAIN, service, service_data: data, return_response: true });
  return reply?.response ?? {};
}

/** False only when Home Assistant says the user is not an administrator; the server decides anyway. */
export const isAdmin = (hass) => hass?.user?.is_admin !== false;

/** Whether the integration that carries the actions is loaded. */
export const hasActions = (hass) => !hass?.services || DOMAIN in hass.services;

/** The firewall rule of a zone card, as the action's fields. */
export function ruleData(rule) {
  if (rule.kind === 'service') return { kind: 'service', service: rule.service };
  if (rule.kind === 'port') return { kind: 'port', port: rule.port, protocol: rule.protocol };
  return { kind: 'forward', port: rule.port, protocol: rule.protocol, to_address: rule.toaddr, to_port: rule.toport };
}

/**
 * The agent's failure an error stands for: `{ failed, detail, interface }` with the
 * agent's own codes, or null when the error is not the agent's answer (Home Assistant
 * refused the call, the agent was not reached).
 */
export function agentFailure(err) {
  if (err?.translation_domain !== DOMAIN || typeof err.translation_key !== 'string') return null;
  const key = err.translation_key;
  const p = err.translation_placeholders ?? {};
  if (key.startsWith('refused_')) return { failed: 'refused', detail: p.reason ?? '', ...(p.interface && { interface: p.interface }) };
  if (key === 'failed_other') return { failed: p.code ?? '', detail: p.detail ?? '' };
  if (key.startsWith('failed_')) return { failed: key.slice('failed_'.length).replaceAll('_', '-'), detail: p.detail ?? '' };
  return null;
}

const worded = (t, key, vars) => {
  const text = t(key, vars);
  return text === key ? undefined : text;
};

/** An agent failure in the user's language; codes without wording are shown as they are. */
export function failureText(t, failure) {
  let detail = failure.detail ?? '';
  if (failure.failed === 'refused') detail = worded(t, `admin.reason.${detail}`, { iface: failure.interface ?? '' }) ?? detail;
  if (failure.failed === 'invalid') detail = worded(t, `admin.invalid.${detail}`) ?? detail;
  return worded(t, `admin.failed.${failure.failed}`, { detail })
    ?? t('admin.failed.other', { code: failure.failed, detail });
}

/** Any error of an action, in the user's language. */
export function errorText(t, hass, err) {
  const failure = agentFailure(err);
  if (failure) return failureText(t, failure);
  if (err?.translation_domain === DOMAIN) {
    const text = worded(t, `admin.error.${err.translation_key}`, err.translation_placeholders ?? {});
    if (text) return text;
  }
  // Home Assistant's own refusals carry no key of this integration.
  if (!isAdmin(hass)) return t('admin.adminOnly');
  if (err?.code === 'not_found' || !hasActions(hass)) return t('admin.noIntegration');
  return t('form.failed', { error: err?.message ?? String(err) });
}

/**
 * The action calls a form makes when it is saved (form-card.js), in order.
 *
 * - `submit.service`: one call. Its data is `submit.data`, the current state of each
 *   entity in `submit.dataFrom`, then each field's value under the field's `key`. In
 *   `edit` mode only the fields the person changed are sent, plus those marked `always`;
 *   a field marked `omitEmpty` is left out when empty (a passphrase left blank is kept).
 * - otherwise one call per changed field that names its own `service`.
 */
export function plannedCalls(config, values, dirty, stateOf) {
  const { mode = 'edit', fields, submit } = config;
  // A choice field sends the value of the chosen choice (a boolean, a list), not its key.
  const value = (f) => (f.choices ? f.choices.find((c) => c.key === values[fieldId(f)])?.value : values[fieldId(f)] ?? '');
  if (submit.service) return [{ service: submit.service, data: { ...actionData(submit, stateOf), ...fieldData() } }];
  return fields.filter((f) => f.service && dirty.has(fieldId(f)))
    .map((f) => ({ service: f.service.name, data: { ...f.service.data, [f.key]: value(f) } }));

  function fieldData() {
    const data = {};
    for (const f of fields) {
      if (!f.key || (mode === 'edit' && !f.always && !dirty.has(fieldId(f)))) continue;
      if (f.omitEmpty && value(f) === '') continue;
      if (value(f) === undefined) continue;
      // A spread field holds several values (a channel and its width): each goes under its own key.
      if (f.spread) Object.assign(data, value(f));
      else data[f.key] = value(f);
    }
    return data;
  }
}

/** A field's key in the form's values: its entity, or its entity and the attribute it reads. */
export const fieldId = (f) => (f.attribute ? `${f.entity}#${f.attribute}` : f.entity);

/** The choice whose value is what the attribute holds now ('' when none is). */
export function choiceOf(f, attributes) {
  const now = JSON.stringify(attributes?.[f.attribute]);
  // `is`: what the attribute holds for this choice, when it is not the value sent.
  return f.choices.find((c) => JSON.stringify(c.is ?? c.value) === now)?.key ?? '';
}

/** The fixed part of an action's data: literals, then entity states read when the call is made. */
export function actionData(action, stateOf) {
  const data = { ...action.data };
  for (const [key, entity] of Object.entries(action.dataFrom ?? {})) data[key] = stateOf(entity);
  return data;
}
