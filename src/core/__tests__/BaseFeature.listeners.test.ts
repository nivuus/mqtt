// src/core/__tests__/BaseFeature.listeners.test.ts
//
// One feature's message handler failing must neither crash the agent (a
// rejected async listener is an unhandled rejection, on which it exits) nor
// keep the other features' handlers from receiving the message.

import { BaseFeature } from '../BaseFeature';
import { MockMqttClient } from '../../mqtt/__tests__/mocks/MockMqttClient';
import { unhandledRejectionsDuring } from '../../mqtt/__tests__/mocks/unhandledRejections';
import logger from '../../utils/logger';

jest.mock('../../config', () => ({
  getConfigManager: jest.fn(() => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Test', identifiers: ['nivuus'], manufacturer: 'T', model: 'A', sw_version: '1' },
      features: { probe: { enabled: true } },
    },
  })),
}));

class ProbeFeature extends BaseFeature {
  constructor(client: MockMqttClient, private readonly handler: (topic: string) => void | Promise<void>) {
    super(client, 'probe');
  }
  protected async publishDiscovery(): Promise<void> { /* none */ }
  protected async update(): Promise<void> { /* none */ }
  protected async setup(): Promise<void> { this.listenToMessages((topic) => this.handler(topic)); }
}

beforeEach(() => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => {});
  }
});

afterEach(() => jest.restoreAllMocks());

describe('BaseFeature.listenToMessages', () => {
  it('contains a handler that throws or rejects, and still feeds the next one', async () => {
    const client = new MockMqttClient();
    await client.connect();
    const received: string[] = [];
    await new ProbeFeature(client, () => { throw new Error('sync failure'); }).start();
    await new ProbeFeature(client, async () => { throw new Error('async failure'); }).start();
    await new ProbeFeature(client, (topic) => { received.push(topic); }).start();

    const reasons = await unhandledRejectionsDuring(async () => {
      client.simulateMessage('a/topic', 'x');
    });

    expect(reasons).toEqual([]);
    expect(received).toEqual(['a/topic']);
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('removes the handler on stop()', async () => {
    const client = new MockMqttClient();
    await client.connect();
    const handler = jest.fn();
    const feature = new ProbeFeature(client, handler);
    await feature.start();
    await feature.stop();
    client.simulateMessage('a/topic', 'x');
    expect(handler).not.toHaveBeenCalled();
    expect(client.listenerCount('message')).toBe(0);
  });
});

class CommandFeature extends BaseFeature {
  constructor(client: MockMqttClient, private readonly handler: (topic: string, payload: string) => void) {
    super(client, 'probe');
  }
  protected async publishDiscovery(): Promise<void> { /* none */ }
  protected async update(): Promise<void> { /* none */ }
  protected async setup(): Promise<void> { this.listenToCommands((topic, payload) => this.handler(topic, payload.toString())); }
}

describe('BaseFeature.listenToCommands', () => {
  const COMMAND = 'system_agent/nivuus/probe/thing/set';

  it('delivers a live command and drops a retained one, which the broker replays on every subscription', async () => {
    const client = new MockMqttClient();
    await client.connect();
    const handler = jest.fn();
    await new CommandFeature(client, handler).start();

    client.simulateMessage(COMMAND, 'replayed', { retain: true });
    client.simulateMessage(COMMAND, 'live');

    expect(handler.mock.calls).toEqual([[COMMAND, 'live']]);
  });

  it('names the topic of a retained command of its own tree, and stays silent about other trees', async () => {
    const client = new MockMqttClient();
    await client.connect();
    await new CommandFeature(client, jest.fn()).start();

    client.simulateMessage('homeassistant/sensor/nivuus/x/config', '{}', { retain: true });
    expect(logger.warn).not.toHaveBeenCalled();
    client.simulateMessage(COMMAND, 'replayed', { retain: true });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect((logger.warn as jest.Mock).mock.calls[0][0]).toContain(COMMAND);
  });

  it('removes the handler on stop()', async () => {
    const client = new MockMqttClient();
    await client.connect();
    const handler = jest.fn();
    const feature = new CommandFeature(client, handler);
    await feature.start();
    await feature.stop();
    client.simulateMessage(COMMAND, 'live');
    expect(handler).not.toHaveBeenCalled();
    expect(client.listenerCount('message')).toBe(0);
  });
});
