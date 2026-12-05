// Network side of the model: interfaces, bridges, WAN, firewall, Wi-Fi.

import { naturalCompare } from './lookup.js';

const FW = 'firewalld_manager';
// Zone select of the retired forward form (agent before 2026-11-10): not an
// interface. Home Assistant drops it once the new agent withdraws it.
const FORM_SELECTS = new Set(['forward']);

export function traffic(q, iface) {
  return {
    down: q.id(`network_stats_${iface}_download_speed`),
    up: q.id(`network_stats_${iface}_upload_speed`),
    totalDown: q.id(`network_stats_${iface}_total_downloaded`),
    totalUp: q.id(`network_stats_${iface}_total_uploaded`),
  };
}

/** Interfaces firewalld knows, with the select that moves them between zones. */
export function interfaces(q) {
  return q.all(`${FW}_(.+)_zone_select`)
    .filter(({ match }) => !FORM_SELECTS.has(match[1]))
    .map(({ match, entityId }) => ({
      // The agent states the real name; an older agent leaves only the one in the entity's id.
      name: q.attr(entityId, 'interface') ?? match[1],
      zoneSelect: entityId,
      zone: q.state(entityId)?.state,
      traffic: traffic(q, match[1]),
    }))
    .sort((a, b) => naturalCompare(a.name, b.name));
}

export function bridges(q, ifaces) {
  return q.all('connected_devices_(.+)_bridge_info')
    .map(({ match, entityId }) => {
      const name = match[1];
      const iface = ifaces.find((i) => i.name.toLowerCase() === name.toLowerCase());
      return {
        name,
        info: entityId,
        devices: q.id(`connected_devices_${name}_devices`),
        count: q.id(`connected_devices_${name}_device_count`),
        zoneSelect: iface?.zoneSelect,
        zone: iface?.zone,
        traffic: traffic(q, name),
      };
    })
    // Busiest network first: the home LAN, then guests, then the rest.
    .sort((a, b) => (Number(q.state(b.count)?.state) || 0) - (Number(q.state(a.count)?.state) || 0)
      || naturalCompare(a.name, b.name));
}

export function pppoe(q) {
  const connection = q.id('pppoe_credentials_connection_status');
  return {
    connection,
    iface: q.attr(connection, 'interface'),
    username: q.id('pppoe_credentials_username_input'),
    password: q.id('pppoe_credentials_password_input'),
    save: q.id('pppoe_credentials_save_credentials_btn'),
    test: q.id('pppoe_credentials_test_connection_btn'),
    configFound: q.id('pppoe_credentials_config_found'),
    lastAction: q.id('pppoe_credentials_last_action'),
  };
}

/**
 * Uplinks are the interfaces firewalld puts in the `external` zone, minus
 * the PPPoE link, which is the fallback uplink and has its own section.
 */
export function wan(ifaces, ppp) {
  return ifaces.filter((i) => i.zone === 'external' && i.name !== ppp.iface);
}

export function guestVpn(q) {
  return {
    // The owner's choice, read-only (switching is the admin action nivuus_wizard.set_guest_vpn).
    enabled: q.id('guest_vpn_enabled'),
    state: q.id('guest_vpn_state'),
    exitIp: q.id('guest_vpn_exit_ip'),
    onOrange: q.id('guest_vpn_on_orange'),
  };
}

export function firewall(q, ifaces) {
  const activeZones = q.id(`${FW}_active_zones_summary`);
  const zones = q.all(`${FW}_(.+)_services`)
    .map(({ match }) => {
      const zone = match[1];
      const services = q.id(`${FW}_${zone}_services`);
      const ports = q.id(`${FW}_${zone}_ports`);
      const forwards = q.id(`${FW}_${zone}_port_forwards`);
      // Each of these sensors states how many entries its list holds.
      const ruleCount = [services, ports, forwards]
        .map((e) => Number(q.state(e)?.state))
        .filter(Number.isFinite)
        .reduce((a, b) => a + b, 0);
      return {
        name: zone,
        services,
        ports,
        forwards,
        ruleCount,
        masquerade: q.id(`${FW}_${zone}_masquerade`),
        interfaces: ifaces.filter((i) => i.zone === zone).map((i) => i.name),
        // Interfaces firewalld holds in the zone that have no select (Docker bridges, tunnels).
        otherInterfaces: (q.attr(activeZones, zone) ?? []).filter((n) => !ifaces.some((i) => i.name === n)).length,
      };
    })
    .sort((a, b) => naturalCompare(a.name, b.name));
  return {
    zones,
    interfaces: ifaces,
    lastAction: q.id(`${FW}_last_action`),
    activeZones,
  };
}

/**
 * The 5 GHz radio sensor (radioChange.ts): state = the live channel; attributes = what it
 * runs (`setting`), what its file says (`configured`) and every `<channel>/<width>` it can
 * take, those behind a radar listen apart. Undefined when the agent publishes none.
 */
function radio5(q, entity) {
  const options = q.attr(entity, 'options');
  if (!entity || !Array.isArray(options)) return undefined;
  return {
    entity, options,
    radar: q.attr(entity, 'radar') ?? [],
    listen: q.attr(entity, 'radar_listen_s') ?? 0,
    setting: q.attr(entity, 'setting'),
  };
}

export function wifi(q) {
  const HM = 'hostapd_manager';
  const summary = q.id(`${HM}_ssids_summary`);
  const listed = q.attr(summary, 'list') ?? [];
  const networks = q.all(`${HM}_network_(\\d+)_name`)
    .map(({ match, entityId }) => {
      const n = match[1];
      const ssid = q.state(entityId)?.state;
      return {
        n: Number(n),
        ssid: entityId,
        password: q.id(`${HM}_network_${n}_password`),
        security: q.id(`${HM}_network_${n}_security`),
        status: q.id(`${HM}_network_${n}_status`),
        apply: q.id(`${HM}_network_${n}_apply`),
        delete: q.id(`${HM}_network_${n}_delete`),
        label: ssid,
        bridge: listed.find((l) => l.name === ssid)?.bridge,
        // A radio's main network never leaves its radio (published by the agent since its bands setting).
        main: q.attr(q.id(`${HM}_network_${n}_status`), 'main'),
      };
    })
    .sort((a, b) => a.n - b.n);
  return {
    summary,
    networks,
    lastAction: q.id(`${HM}_last_action`),
    radio: radio5(q, q.id(`${HM}_radio_5ghz`)),
    // Bridges a new network can join, as the agent offers them.
    bridgeOptions: q.attr(q.id(`${HM}_new_bridge_select`), 'options') ?? [],
    newNetwork: {
      ssid: q.id(`${HM}_new_ssid_input`),
      password: q.id(`${HM}_new_password_input`),
      security: q.id(`${HM}_new_security_select`),
      bridge: q.id(`${HM}_new_bridge_select`),
      add: q.id(`${HM}_add_hotspot_btn`),
    },
  };
}

/** The sensor listing the DHCP reservations (state: how many; attributes: the lists). */
export const dhcpReservations = (q) => q.id('dhcp_reservations_list');

/** Bridges whose clients can be given a fixed address: never the guest network. */
export const RESERVABLE_BRIDGES = ['localBridge', 'internalBridge'];
