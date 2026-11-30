// The controls that act on the host: restart a service, power a VM, reload hostapd,
// test the UPS battery, switch the guest VPN.
//
// The agent also exposes them as MQTT buttons and a switch, but any Home Assistant user
// can press those: the broker sees one client for all of them. These rows call the
// admin-only actions of nivuus_wizard instead, and only the ones the loaded integration
// offers, so an older integration shows no control rather than one that fails.
//
// Each control is keyed on the entity that reads the thing it acts on (a service's status,
// a VM's state), never on the MQTT button: the buttons can be withdrawn without hiding them.

import { DOMAIN } from '../edit/admin-service.js';
import { adminAction, adminRow, adminTap, row } from '../cards.js';

/** Whether `service` of nivuus_wizard is loaded; true when the services are not known. */
export function offeredBy(hass) {
  return (service) => !hass?.services || Boolean(hass.services[DOMAIN]?.[service]);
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

/**
 * The guest VPN switch as a read-only state: no toggle, and no tap either, since its
 * more-info dialog holds a toggle that would publish the MQTT command.
 */
export const guestVpnState = (v, t) => row(v.switch, t('name.guestVpn'), { type: 'simple-entity', tap_action: { action: 'none' } });

/** The guest VPN: its state, then the one action that changes it. */
export function guestVpnRows(v, t, offers) {
  const shown = v.switch && offers('set_guest_vpn');
  const only = (condition, r) => r && { type: 'conditional', conditions: [{ condition: 'state', entity: v.switch, ...condition }], row: r };
  return [
    guestVpnState(v, t),
    // Not "off": before any choice is saved the switch is unknown, and it must be possible to turn it on.
    only({ state_not: 'on' }, adminRow(shown, t('action.vpnOn'), 'mdi:shield-lock', t('action.turnOn'),
      adminTap('set_guest_vpn', { enabled: true }))),
    only({ state: 'on' }, adminRow(shown, t('action.vpnOff'), 'mdi:shield-off-outline', t('action.turnOff'),
      adminTap('set_guest_vpn', { enabled: false }, t('confirm.vpnOff')))),
  ];
}
