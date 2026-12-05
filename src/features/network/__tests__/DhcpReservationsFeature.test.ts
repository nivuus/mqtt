import { SubscribingMqttClient } from './subscribingMqttClient';
import { DhcpReservations } from '../DhcpReservationsFeature';
import { DhcpReservationStore } from '../dhcpReservations';
import logger from '../../../utils/logger';
import { Fixture, LAPTOP, makeFixture } from './dhcpReservationsHarness';
import { promises as fs } from 'fs';

jest.mock('../../../utils/logger');
jest.mock('../../../config', () => ({
  getConfigManager: () => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Nivuus', identifiers: ['nivuus'], manufacturer: 'Nivuus', model: 'Agent', sw_version: '1.0' },
      features: { dhcp_reservations: { enabled: true, update_interval_seconds: 0 } },
      logging: { level: 'info' },
    },
  }),
}));

const STATE = 'system_agent/nivuus/dhcp_reservations/list/state';
const ATTRIBUTES = 'system_agent/nivuus/dhcp_reservations/list/attributes';

let mqtt: SubscribingMqttClient;
let fixture: Fixture;
let feature: DhcpReservations;

beforeEach(async () => {
  jest.clearAllMocks();
  fixture = await makeFixture();
  mqtt = new SubscribingMqttClient();
  await mqtt.connect();
  feature = new DhcpReservations(mqtt, 'dhcp_reservations', fixture.store);
});
afterEach(async () => {
  await feature.stop();
  await fs.rm(fixture.dir, { recursive: true, force: true });
});

const attributes = () => JSON.parse(mqtt.payloadsOn(ATTRIBUTES).pop() ?? 'null');

describe('DhcpReservations sensor', () => {
  it('announces one sensor whose unique_id is built from the feature name and the object id', async () => {
    await feature.start();
    const config = mqtt.publishedMessages.find((m) => m.topic.endsWith('/nivuus_dhcp_reservations_list/config'));
    expect(config).toBeDefined();
    const payload = JSON.parse(String(config!.message));
    expect(payload.unique_id).toBe('nivuus_dhcp_reservations_list');
    expect(payload.state_topic).toBe(STATE);
    expect(payload.json_attributes_topic).toBe(ATTRIBUTES);
  });

  it('publishes the count as state and exactly the snapshot as attributes at start', async () => {
    await fixture.store.reserve({ mac: LAPTOP, ip: '192.168.0.60', label: 'laptop' });
    await feature.start();
    expect(mqtt.payloadsOn(STATE).pop()).toBe('1');
    expect(attributes()).toEqual(JSON.parse(JSON.stringify(await fixture.store.snapshot())));
    expect(Object.keys(attributes()).sort()).toEqual(['foreign', 'hostsdir_configured', 'legacy', 'reservations', 'stale_bridges']);
  });

  it('republishes after a successful reserve and release', async () => {
    await feature.start();
    expect(mqtt.payloadsOn(STATE).pop()).toBe('0');
    expect(await feature.reserve({ mac: LAPTOP, ip: '192.168.0.60', label: 'laptop' })).toMatchObject({ ok: true, ip: '192.168.0.60' });
    expect(mqtt.payloadsOn(STATE).pop()).toBe('1');
    expect(attributes().reservations).toEqual([expect.objectContaining({ mac: LAPTOP, ip: '192.168.0.60' })]);
    expect(await feature.release({ mac: LAPTOP })).toMatchObject({ ok: true });
    expect(mqtt.payloadsOn(STATE).pop()).toBe('0');
  });

  it('publishes nothing after a refused change', async () => {
    await feature.start();
    const before = mqtt.publishedMessages.length;
    expect(await feature.reserve({ mac: LAPTOP, ip: '192.168.0.999' })).toEqual({ ok: false, failed: 'invalid', detail: 'ip' });
    expect(await feature.release({ mac: 'nope' })).toMatchObject({ ok: false });
    expect(mqtt.publishedMessages.length).toBe(before);
  });

  it('logs a failed read and publishes no state, stale or empty', async () => {
    await fs.rm(fixture.hostsDir, { recursive: true });
    await feature.start();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Cannot read the DHCP reservations'));
    expect(mqtt.payloadsOn(STATE)).toEqual([]);
    expect(mqtt.payloadsOn(ATTRIBUTES)).toEqual([]);
  });

  it('keeps the answer of a change that took effect when the republish read fails', async () => {
    await feature.start();
    jest.spyOn(DhcpReservationStore.prototype, 'snapshot').mockRejectedValueOnce(new Error('boom'));
    expect(await feature.reserve({ mac: LAPTOP, ip: '192.168.0.60' })).toMatchObject({ ok: true });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});
