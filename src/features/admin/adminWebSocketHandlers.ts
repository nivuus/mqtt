/**
 * WebSocket API of the privileged changes: `admin.firewall_rule`, `admin.interface_zone`,
 * `admin.wifi_create`, `admin.wifi_update`, `admin.wifi_delete`, `admin.pppoe_credentials`.
 *
 * Home Assistant reaches the broker as one client, so on the MQTT command topics the agent
 * cannot tell an administrator from any other Home Assistant user. This channel is the one
 * an admin-only Home Assistant service uses instead: the token is held by Home Assistant,
 * which checks who is calling.
 *
 * Each action calls the method of the running feature that the MQTT command of the same
 * change calls: one validation, one policy, one writer, whichever channel asked. The answer
 * is that method's structured result (`ok`, else `failed` and `detail` as codes); nothing is
 * thrown for a refusal, so the caller can word it in its user's language. Params carry
 * passphrases: nothing here logs or quotes a value.
 */
import { BaseFeature } from '../../core/BaseFeature';
import { FeatureHandlers } from '../../websocket/types';
import { WizardHandler } from '../../websocket/WizardHandler';
import { FirewallManager } from '../firewall/FirewallManager';
import { HostapdManager } from '../wifi/HostapdManager';
import { PppoeCredentials } from '../network/PppoeCredentials';
import { NetworkChanges } from '../wifi/wifiChanges';

/** What the handlers need from the features; an absent one is not enabled on this agent. */
export interface AdminFeatures {
  firewall?: Pick<FirewallManager, 'changeRule' | 'changeInterfaceZone'>;
  wifi?: Pick<HostapdManager, 'createNetwork' | 'updateNetwork' | 'deleteNetwork'>;
  pppoe?: Pick<PppoeCredentials, 'changeCredentials'>;
}

type Params = Record<string, unknown>;
type Answer = { ok: boolean; failed?: string; detail?: string };

const unavailable = (feature: string): Answer => ({ ok: false, failed: 'unavailable', detail: feature });
const malformed = (field: string): Answer => ({ ok: false, failed: 'invalid', detail: field });

/** The first of `required` that is not a string, or of `optional` that is present and not one. */
function malformedField(params: Params, required: string[], optional: string[] = []): string | null {
  for (const key of required) if (typeof params[key] !== 'string') return key;
  for (const key of optional) if (params[key] !== undefined && typeof params[key] !== 'string') return key;
  return null;
}

export function createAdminHandlers({ firewall, wifi, pppoe }: AdminFeatures): FeatureHandlers {
  return {
    // { op: 'add' | 'remove', zone, rule: { kind, ... } } -- the JSON the rule/set topic takes.
    firewall_rule: async (params) => (firewall ? firewall.changeRule(params) : unavailable('firewalld_manager')),

    // { interface, zone }
    interface_zone: async (params) => (
      firewall ? firewall.changeInterfaceZone(params.interface, params.zone) : unavailable('firewalld_manager')),

    // { ssid, password?, security, bridge? }
    wifi_create: async (params) => {
      if (!wifi) return unavailable('hostapd_manager');
      const bad = malformedField(params, ['ssid', 'security'], ['password', 'bridge']);
      if (bad) return malformed(bad);
      return wifi.createNetwork({
        ssid: params.ssid as string,
        password: (params.password as string | undefined) ?? '',
        securityType: params.security as string,
        bridge: params.bridge as string | undefined,
      });
    },

    // { ssid, new_ssid?, password?, security? } -- only what changes; an empty password keeps the stored one.
    wifi_update: async (params) => {
      if (!wifi) return unavailable('hostapd_manager');
      const bad = malformedField(params, ['ssid'], ['new_ssid', 'password', 'security']);
      if (bad) return malformed(bad);
      const changes: NetworkChanges = {
        ...(params.new_ssid !== undefined && { ssid: params.new_ssid as string }),
        ...(params.password !== undefined && { password: params.password as string }),
        ...(params.security !== undefined && { securityType: params.security as string }),
      };
      return wifi.updateNetwork(params.ssid as string, changes);
    },

    // { ssid }
    wifi_delete: async (params) => {
      if (!wifi) return unavailable('hostapd_manager');
      const bad = malformedField(params, ['ssid']);
      return bad ? malformed(bad) : wifi.deleteNetwork(params.ssid as string);
    },

    // { username, password? } -- an empty or absent password keeps the stored one.
    pppoe_credentials: async (params) => {
      if (!pppoe) return unavailable('pppoe_credentials');
      const bad = malformedField(params, ['username'], ['password']);
      return bad ? malformed(bad) : pppoe.changeCredentials(params.username as string, (params.password as string | undefined) ?? '');
    },
  };
}

/** Registers the `admin` feature with whichever of the three features this agent runs. */
export function registerAdminHandlers(wizard: WizardHandler | null, features: BaseFeature[]): void {
  if (!wizard) return;
  wizard.registerFeature('admin', createAdminHandlers({
    firewall: features.find((f): f is FirewallManager => f instanceof FirewallManager),
    wifi: features.find((f): f is HostapdManager => f instanceof HostapdManager),
    pppoe: features.find((f): f is PppoeCredentials => f instanceof PppoeCredentials),
  }));
}
