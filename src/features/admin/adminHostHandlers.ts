/**
 * The `admin` actions that act on the host rather than change its configuration:
 * `admin.restart_service`, `admin.vm_command`, `admin.wifi_reload`, `admin.guest_vpn`,
 * `admin.ups_battery_test`.
 *
 * Each was only an MQTT button or switch, and Home Assistant is one broker client for all
 * its users: any of them could restart docker or NetworkManager, power the VM off or send
 * the guests' traffic out through the household's own address. Like the configuration
 * changes (adminWebSocketHandlers.ts), each action calls the method of the running feature
 * that its MQTT command calls, and answers that method's ActionResult.
 *
 * Names are the ones the MQTT topics use (`networkmanager`, the VM's object id), which is
 * what a Home Assistant entity exposes; the feature resolves them against what it watches.
 */
import { BaseFeature } from '../../core/BaseFeature';
import { FeatureHandlers } from '../../websocket/types';
import { SystemdServices } from '../services/SystemdServices';
import { VmManager } from '../vm/VmManager';
import { HostapdManager } from '../wifi/HostapdManager';
import { GuestVpn } from '../vpn/GuestVpn';
import { UpsMonitor } from '../ups/UpsMonitor';
import { malformed, malformedField, unavailable } from './adminAnswers';

/** What the handlers need from the features; an absent one is not enabled on this agent. */
export interface AdminHostFeatures {
  services?: Pick<SystemdServices, 'restart'>;
  vms?: Pick<VmManager, 'runCommand'>;
  hostapd?: Pick<HostapdManager, 'reload'>;
  guestVpn?: Pick<GuestVpn, 'switchTo'>;
  ups?: Pick<UpsMonitor, 'startBatteryTest'>;
}

export function createAdminHostHandlers({ services, vms, hostapd, guestVpn, ups }: AdminHostFeatures): FeatureHandlers {
  return {
    // { service } -- the unit's topic id, e.g. `networkmanager`.
    restart_service: async (params) => {
      if (!services) return unavailable('systemd_services');
      const bad = malformedField(params, ['service']);
      return bad ? malformed(bad) : services.restart(params.service as string);
    },

    // { vm, command: 'start' | 'stop' | 'restart' } -- `vm` is the VM's object id.
    vm_command: async (params) => {
      if (!vms) return unavailable('vm_manager');
      const bad = malformedField(params, ['vm', 'command']);
      return bad ? malformed(bad) : vms.runCommand(params.vm as string, params.command as string);
    },

    // {} -- hostapd re-reads its files: every Wi-Fi client re-associates.
    wifi_reload: async () => (hostapd ? hostapd.reload() : unavailable('hostapd_manager')),

    // { enabled: boolean }
    guest_vpn: async (params) => {
      if (!guestVpn) return unavailable('guest_vpn');
      return typeof params.enabled === 'boolean' ? guestVpn.switchTo(params.enabled) : malformed('enabled');
    },

    // {}
    ups_battery_test: async () => (ups ? ups.startBatteryTest() : unavailable('ups_monitor')),
  };
}

/** The running features the host actions use, picked from the agent's list. */
export function hostFeaturesOf(features: BaseFeature[]): AdminHostFeatures {
  return {
    services: features.find((f): f is SystemdServices => f instanceof SystemdServices),
    vms: features.find((f): f is VmManager => f instanceof VmManager),
    hostapd: features.find((f): f is HostapdManager => f instanceof HostapdManager),
    guestVpn: features.find((f): f is GuestVpn => f instanceof GuestVpn),
    ups: features.find((f): f is UpsMonitor => f instanceof UpsMonitor),
  };
}
