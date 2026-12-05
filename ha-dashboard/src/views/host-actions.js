// The controls that act on the host: restart a service, power a VM, reload hostapd,
// test the UPS battery, switch the guest VPN.
//
// They used to be MQTT buttons and a switch, which any Home Assistant user could press:
// the broker sees one client for all of them. The agent no longer declares them; these
// rows call the admin-only actions of nivuus_wizard instead, and only the ones the loaded integration
// offers, so an older integration shows no control rather than one that fails.
//
// Each control is keyed on the entity that reads the thing it acts on (a service's status,
// a VM's state, the guest VPN choice).

import { DOMAIN } from '../edit/admin-service.js';
import { adminAction, adminRow, adminTap, row } from '../cards.js';

/** Whether `service` of nivuus_wizard is loaded; true when the services are not known. */
/**
 * Whether the integration offers an action, and with `field`, whether that action declares
 * the field: an older integration refuses a field it does not know, so none is shown.
 */
export function offeredBy(hass) {
  return (service, field) => {
    if (!hass?.services) return true;
    const s = hass.services[DOMAIN]?.[service];
    return Boolean(s && (!field || s.fields?.[field]));
  };
}

const restartTap = (s, t) => adminTap('restart_service', { service: s.name },
  t('confirm.serviceRestart', { service: t.service(s.name) }));

/** A table row action restarting the service `s` (model/operations.js). */
export const restartAction = (s, t, offers) =>
  adminAction(s?.status && offers('restart_service'), t('action.restartShort'), 'mdi:restart', restartTap(s, t));

/** An entities-card row restarting `s`, with its own label and confirmation. */
export const restartRow = (s, t, offers, label, confirm) => adminRow(s?.status && offers('restart_service'),
  label, 'mdi:restart', t('action.restartShort'), adminTap('restart_service', { service: s?.name }, confirm));

/** The table row actions of the VM `v`, each one only in the states it applies to. */
export function vmActions(v, t, offers) {
  if (!offers('control_vm')) return [];
  const tap = (command, confirm) => adminTap('control_vm', { vm: v.name, command }, confirm);
  const when = (states) => ({ entity: v.state, states });
  // libvirt states (virsh domstate): start what is off, stop what runs.
  return [
    { label: t('action.start'), icon: 'mdi:play', tap_action: tap('start'), when: when(VM_STOPPED) },
    { label: t('action.stop'), icon: 'mdi:stop', tap_action: tap('stop', t('confirm.vmStop', { vm: v.name })), when: when(VM_RUNNING) },
    { label: t('action.restartShort'), icon: 'mdi:restart', tap_action: tap('restart', t('confirm.vmRestart', { vm: v.name })), when: when(VM_RUNNING) },
  ];
}

export const VM_RUNNING = ['running', 'paused', 'idle', 'in shutdown'];
export const VM_STOPPED = ['shut off', 'crashed', 'pmsuspended'];

/** Reload hostapd, shown when the agent's Wi-Fi feature is. */
export const reloadWifiRow = (w, t, offers) => adminRow(w.summary && offers('reload_wifi'),
  t('action.reloadHostapd'), 'mdi:reload', t('action.reload'), adminTap('reload_wifi', {}, t('confirm.wifiReload')));

/** Start the UPS quick battery test, shown when the agent reads a UPS. */
export const upsTestRow = (u, t, offers) => adminRow(u.status && offers('test_ups_battery'),
  t('action.upsTest'), 'mdi:battery-sync', t('action.run'), adminTap('test_ups_battery', {}, t('confirm.upsTest')));

/** The owner's guest VPN choice: a read-only sensor (the agent declares no switch). */
export const guestVpnState = (v, t) => row(v.enabled, t('name.guestVpn'));

/**
 * The guest VPN as one line: its name and the one action that changes it, which
 * also says its state (Turn off while it is on). Without the action, the state alone.
 */
export function guestVpnRows(v, t, offers) {
  const shown = v.enabled && offers('set_guest_vpn');
  if (!shown) return [guestVpnState(v, t)];
  const only = (condition, r) => ({ type: 'conditional', conditions: [{ condition: 'state', entity: v.enabled, ...condition }], row: r });
  return [
    // Not "off": before any choice is saved the sensor is unknown, and it must be possible to turn it on.
    only({ state_not: 'on' }, adminRow(true, t('name.guestVpnOff'), 'mdi:shield-off-outline', t('action.turnOn'),
      adminTap('set_guest_vpn', { enabled: true }))),
    only({ state: 'on' }, adminRow(true, t('name.guestVpnOn'), 'mdi:shield-lock', t('action.turnOff'),
      adminTap('set_guest_vpn', { enabled: false }, t('confirm.vpnOff')))),
  ];
}
