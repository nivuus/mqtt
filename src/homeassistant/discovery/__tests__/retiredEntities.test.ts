// The host-action buttons and the guest VPN switch are admin-only Home Assistant actions
// now, and the broker denies their commands to Home Assistant: left in discovery, they
// would be controls that do nothing without an error. The agent empties their retained
// configs, which removes them from Home Assistant, whichever feature declared them.

import { RetiredEntitySweeper, isRetiredConfig } from '../retiredEntities';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import logger from '../../../utils/logger';

const config = (component: string, uniqueId: string) =>
  [`homeassistant/${component}/nivuus/${uniqueId}/config`, JSON.stringify({ unique_id: uniqueId, name: 'x' })] as const;

// Every retired config the production registry held on 2026-11-30.
const RETIRED = [
  config('button', 'nivuus_service_docker_restart'),
  config('button', 'nivuus_service_libvirtd_restart'),
  config('button', 'nivuus_service_firewalld_restart'),
  config('button', 'nivuus_service_hostapd_restart'),
  config('button', 'nivuus_service_networkmanager_restart'),
  config('button', 'nivuus_vm_manager_Windows_start'),
  config('button', 'nivuus_vm_manager_Windows_stop'),
  config('button', 'nivuus_vm_manager_Windows_restart'),
  config('button', 'nivuus_vm_manager_Windows-LTSC-test_restart'),
  config('button', 'nivuus_hostapd_manager_reload_hostapd_btn'),
  config('button', 'nivuus_ups_monitor_battery_test'),
  config('switch', 'nivuus_guest_vpn_switch'),
];

// What stays: the sensors that read what the actions act on, the forms' own button, the
// update entities (update.install is admin-only in Home Assistant), another device.
const KEPT = [
  config('sensor', 'nivuus_service_docker_status'),
  config('sensor', 'nivuus_vm_manager_Windows_state'),
  config('sensor', 'nivuus_guest_vpn_state'),
  config('binary_sensor', 'nivuus_guest_vpn_enabled'),
  config('button', 'nivuus_hostapd_manager_add_hotspot_btn'),
  config('button', 'nivuus_pppoe_credentials_test_connection'),
  config('update', 'nivuus_apt_updates_apt'),
  config('update', 'nivuus_docker_updates_homeassistant'),
  config('sensor', 'nivuus_ups_monitor_test_result'),
  ['homeassistant/button/0x0ceff6fffece4712/bridge_0x0ceff6fffece4712_restart_zigbee2mqtt/config',
    JSON.stringify({ unique_id: 'bridge_0x0ceff6fffece4712_restart_zigbee2mqtt' })] as const,
  // A switch whose unique_id merely contains the retired one.
  config('switch', 'nivuus_guest_vpn_switch_2'),
];

describe('isRetiredConfig', () => {
  it.each(RETIRED)('withdraws %s', (topic, payload) => expect(isRetiredConfig('nivuus', topic, payload)).toBe(true));
  it.each(KEPT)('keeps %s', (topic, payload) => expect(isRetiredConfig('nivuus', topic, payload)).toBe(false));

  it('leaves an already emptied config alone, so its own removal does not loop', () => {
    expect(isRetiredConfig('nivuus', RETIRED[0][0], '')).toBe(false);
  });

  it('matches the component too: a sensor with a retired-looking id stays', () => {
    expect(isRetiredConfig('nivuus', 'homeassistant/sensor/nivuus/nivuus_guest_vpn_switch/config',
      JSON.stringify({ unique_id: 'nivuus_guest_vpn_switch' }))).toBe(false);
  });
});

describe('RetiredEntitySweeper', () => {
  beforeEach(() => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) jest.spyOn(logger, level).mockImplementation(() => logger);
  });
  afterEach(() => jest.restoreAllMocks());

  it('empties each retired config the broker replays, retained, on its own topic, and nothing else', async () => {
    const client = new MockMqttClient();
    await client.connect();
    const sweeper = new RetiredEntitySweeper(client, 'nivuus');
    await sweeper.subscribe();
    expect(client.subscribedTopics).toEqual(['homeassistant/+/nivuus/+/config']);

    for (const [topic, payload] of [...RETIRED, ...KEPT]) client.simulateMessage(topic, payload, { retain: true });
    await new Promise((r) => setImmediate(r));

    const removals = client.publishedMessages.map((m) => [m.topic, String(m.message), m.options?.retain]);
    expect(removals).toEqual(RETIRED.map(([topic]) => [topic, '', true]));
  });
});
