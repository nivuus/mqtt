// A feature switched off in the configuration never runs, so nothing withdrew what it
// declared while it was on: the UPS sensors came back at every Home Assistant restart,
// stuck `unavailable`, after ups_monitor was disabled. The agent empties those configs.
// It never withdraws what an ENABLED feature did not declare at start: an interface
// without an address, a fallback WAN or a hot-plugged disk is absent in its normal state.

import { DisabledFeatureSweeper, ownerOf, SweepInput } from '../disabledFeatures';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import logger from '../../../utils/logger';

const KNOWN = ['network_stats', 'smart_status', 'ups_monitor', 'gpu_monitoring', 'disk_usage', 'windows_disk_usage'];
const topic = (objectId: string) => `homeassistant/sensor/nivuus/${objectId}/config`;

const UPS_STATUS = topic('nivuus_ups_monitor_status');
const UPS_BATTERY = topic('nivuus_ups_monitor_battery_charge');
const LIVE_IFACE = topic('nivuus_network_stats_internalBridge_upload_speed');
// Absent at start in their normal state: kept.
const FALLBACK_WAN = topic('nivuus_network_stats_ppp0_upload_speed');
const HOTPLUG_DISK = topic('nivuus_smart_status_nbd0_smart_health');
// No feature name in the id (GPU sensors): kept even when gpu_monitoring is off.
const GPU = topic('nivuus_gpu_temperature');
const OTHER_DEVICE = 'homeassistant/sensor/0x00124b/temperature/config';

const INPUT: SweepInput = { knownFeatures: KNOWN, enabledFeatures: ['network_stats', 'smart_status'] };

async function replayed(topics: string[]) {
  const client = new MockMqttClient();
  const sweeper = new DisabledFeatureSweeper(client, 'nivuus');
  await client.connect();
  for (const t of topics) client.simulateMessage(t, '{"unique_id":"x"}', { retain: true });
  sweeper.beginCycle();
  return { client, sweeper };
}

const emptied = (client: MockMqttClient) =>
  client.publishedMessages.filter((m) => m.options?.retain && String(m.message) === '').map((m) => m.topic).sort();

describe('ownerOf', () => {
  it('picks the longest feature name the id starts with', () => {
    expect(ownerOf('nivuus', 'nivuus_windows_disk_usage_c_free', KNOWN)).toBe('windows_disk_usage');
    expect(ownerOf('nivuus', 'nivuus_disk_usage_root_free', KNOWN)).toBe('disk_usage');
  });
  it('needs the separator after the feature name', () => {
    expect(ownerOf('nivuus', 'nivuus_network_statsx_a', KNOWN)).toBeUndefined();
  });
});

describe('DisabledFeatureSweeper', () => {
  beforeEach(() => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) jest.spyOn(logger, level).mockImplementation(() => logger);
  });
  afterEach(() => jest.restoreAllMocks());

  it('empties the configs of a feature the configuration does not enable, and nothing else', async () => {
    const { client, sweeper } = await replayed([UPS_STATUS, UPS_BATTERY, LIVE_IFACE, FALLBACK_WAN, HOTPLUG_DISK, GPU, OTHER_DEVICE]);
    await client.publish(LIVE_IFACE, '{"unique_id":"x"}', { retain: true });
    await sweeper.sweep(INPUT);
    expect(emptied(client)).toEqual([UPS_BATTERY, UPS_STATUS].sort());
  });

  it('keeps a disabled feature\'s config that was published on this connection', async () => {
    const { client, sweeper } = await replayed([UPS_STATUS]);
    await client.publish(UPS_STATUS, '{"unique_id":"x"}', { retain: true });
    await sweeper.sweep(INPUT);
    expect(emptied(client)).toEqual([]);
  });

  it('ignores live (non-retained) configs: only the broker\'s replay says what is retained', async () => {
    const client = new MockMqttClient();
    const sweeper = new DisabledFeatureSweeper(client, 'nivuus');
    await client.connect();
    client.simulateMessage(UPS_STATUS, '{"unique_id":"x"}');
    sweeper.beginCycle();
    await sweeper.sweep(INPUT);
    expect(emptied(client)).toEqual([]);
  });

  it('does nothing when the connection changed during the start, or is down at its end', async () => {
    const first = await replayed([UPS_STATUS]);
    await first.client.connect();
    await first.sweeper.sweep(INPUT);
    expect(emptied(first.client)).toEqual([]);

    const second = await replayed([UPS_STATUS]);
    second.client.connected = false;
    await second.sweeper.sweep(INPUT);
    expect(second.client.queuedMessages).toEqual([]);
  });

  it('sends each removal once: an emptied config is forgotten', async () => {
    const { client, sweeper } = await replayed([UPS_STATUS]);
    await sweeper.sweep(INPUT);
    client.publishedMessages = [];
    sweeper.beginCycle();
    await sweeper.sweep(INPUT);
    expect(emptied(client)).toEqual([]);
  });
});
