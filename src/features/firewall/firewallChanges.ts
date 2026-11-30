// src/features/firewall/firewallChanges.ts
//
// The two changes anyone may ask of the firewall — one rule in one zone, one
// interface to another zone — decided and applied in one place. The MQTT command
// topics (FirewallManager) and the token WebSocket (admin and wizard actions) both
// end here, so neither channel can open what the other refuses: a rule is only
// added to a zone proven local, and only a local interface moves, to a local zone
// (localZones.ts). Removing a rule closes, and is allowed anywhere.

import { Validators, rejectInvalid } from '../../utils/validators';
import logger from '../../utils/logger';
import { Exposure, ExposureView, readExposure } from './localZones';
import { applyRule, moveInterface, validateRuleCommand, RuleResult } from './firewallRules';

export type Refusal = Required<Pick<RuleResult, 'ok' | 'failed' | 'detail'>> & Pick<RuleResult, 'interface'>;

/** The outcome of moving `moved` to `zone`; `interface` is the one that keeps a zone from being proven local. */
export interface ZoneChangeResult {
  ok: boolean;
  moved: string;
  zone: string;
  failed?: 'invalid' | 'refused' | 'permanent' | 'runtime';
  /** The refused field, the refusal's reason code, or firewalld's own message. */
  detail?: string;
  interface?: string;
}

/**
 * Why a change is refused, or null when `check` finds only local networks. Decided from
 * the host's own interfaces and routes, read when the request arrives; what cannot be
 * read is refused.
 */
export async function refusalOf(check: (view: ExposureView) => Exposure, source: string): Promise<Refusal | null> {
  let exposure: Exposure;
  try {
    exposure = check(await readExposure());
  } catch (error: any) {
    logger.error(`[${source}] Cannot tell local zones from exposed ones: ${error.message}`);
    exposure = { local: false, reason: 'network-unreadable' };
  }
  if (exposure.local) return null;
  logger.warn(`[${source}] Refused (${exposure.reason}${exposure.interface ? `, ${exposure.interface}` : ''})`);
  return { ok: false, failed: 'refused', detail: exposure.reason, ...(exposure.interface && { interface: exposure.interface }) };
}

/** Whether a rule may be added to `zone`: only when every interface it holds is local. */
export function refusalToOpen(zone: string, source: string): Promise<Refusal | null> {
  return refusalOf((view) => view.zone(zone), source);
}

/**
 * Validates, decides and applies one rule change. `data` is the decoded request
 * (`{ id?, op, zone, rule }`), from whichever channel it came.
 */
export async function changeRule(data: unknown, zones: string[], source: string): Promise<RuleResult> {
  const parsed = validateRuleCommand(data, zones);
  if ('error' in parsed) {
    rejectInvalid('rule', parsed.error, source);
    return { id: parsed.id, ok: false, failed: 'invalid', detail: parsed.error };
  }
  logger.info(`Firewall rule: ${parsed.op} ${JSON.stringify(parsed.rule)} in zone ${parsed.zone}`);
  const refusal = parsed.op === 'add' ? await refusalToOpen(parsed.zone, source) : null;
  if (refusal) return { ...parsed, ...refusal };
  const result = await applyRule(parsed);
  if (!result.ok) logger.error(`Firewall rule change failed (${result.failed}): ${result.detail}`);
  return result;
}

/**
 * Moves an interface to another zone, permanently and at runtime. The interface must be
 * local, and so must everything the destination already holds: an uplink never moves,
 * nothing moves next to one, nor into a zone without interface (an accept-all `trusted`
 * is one).
 */
export async function changeInterfaceZone(iface: unknown, zone: unknown, source: string): Promise<ZoneChangeResult> {
  const moved = typeof iface === 'string' ? iface : '';
  const target = typeof zone === 'string' ? zone : '';
  const invalid = !Validators.isInterface(moved) ? 'interface' : !Validators.isZone(target) ? 'zone' : null;
  if (invalid) {
    rejectInvalid(invalid, `${moved} -> ${target}`, source);
    return { ok: false, moved, zone: target, failed: 'invalid', detail: invalid };
  }
  logger.info(`Moving interface ${moved} to zone ${target}`);
  const refusal = await refusalOf((view) => {
    const exposure = view.iface(moved);
    return exposure.local ? view.zone(target) : exposure;
  }, source);
  if (refusal) return { moved, zone: target, ...refusal };
  const outcome = await moveInterface(moved, target);
  if (!outcome.ok) logger.error(`Moving ${moved} to ${target} failed (${outcome.failed}): ${outcome.detail}`);
  return { moved, zone: target, ...outcome } as ZoneChangeResult;
}
