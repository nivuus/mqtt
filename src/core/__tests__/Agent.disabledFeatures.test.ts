// src/core/__tests__/Agent.disabledFeatures.test.ts
//
// After a full start, the agent empties the retained discovery configs of the
// features its configuration switched off, and keeps its own alert and event
// sensors, which onConnected publishes before any feature starts.

import { MockMqttClient } from '../../mqtt/__tests__/mocks/MockMqttClient';
import logger from '../../utils/logger';

jest.mock('../../config', () => ({
  getConfigManager: jest.fn(() => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Test', identifiers: ['nivuus'], manufacturer: 'T', model: 'A', sw_version: '1' },
      features: { ups_monitor: { enabled: false } },
    },
  })),
}));

const clients: MockMqttClient[] = [];
jest.mock('../../mqtt/MqttClient', () => ({
  MqttClient: jest.fn(() => {
    const client = new MockMqttClient();
    clients.push(client);
    return client;
  }),
}));

import { Agent } from '../Agent';

beforeEach(() => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => {});
  }
});
afterEach(() => jest.restoreAllMocks());

function newAgent(): Agent {
  const onSpy = jest.spyOn(process, 'on').mockImplementation(() => process);
  try {
    return new Agent();
  } finally {
    onSpy.mockRestore();
  }
}

const ALERT = 'homeassistant/sensor/nivuus/alert/config';
const EVENT = 'homeassistant/sensor/nivuus/event/config';
const UPS = 'homeassistant/sensor/nivuus/nivuus_ups_monitor_status/config';
const ZIGBEE = 'homeassistant/sensor/0x00124b/temperature/config';

it('withdraws a disabled feature\'s retained config after the start, and keeps its own sensors', async () => {
  const agent = newAgent();
  await agent.start();
  const client = clients[clients.length - 1];
  await new Promise((r) => setImmediate(r));
  client.publishedMessages = [];

  client.connected = true;
  client.emit('connect');
  // The broker's replay of the device's retained configs, at subscription.
  for (const topic of [ALERT, EVENT, UPS, ZIGBEE]) client.simulateMessage(topic, '{"unique_id":"x"}', { retain: true });
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));

  const emptied = client.publishedMessages
    .filter((m) => m.options?.retain && String(m.message) === '')
    .map((m) => m.topic);
  expect(emptied).toEqual([UPS]);
});
