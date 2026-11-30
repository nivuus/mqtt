// src/features/vm/__tests__/VmManager.commands.test.ts
//
// A VM button press is an event. Retained on the command topic, it would be
// replayed by the broker on every reconnection of the agent and stop or
// restart the VM each time.

import { VmManager } from '../VmManager';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import { execute_argv } from '../../../utils/exec';
import logger from '../../../utils/logger';

jest.mock('../../../config', () => ({
  getConfigManager: jest.fn(() => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Test', identifiers: ['nivuus'], manufacturer: 'T', model: 'A', sw_version: '1' },
      features: { vm_manager: { enabled: true, update_interval_seconds: 0 } },
    },
  })),
}));

jest.mock('../../../utils/exec', () => ({ execute_argv: jest.fn() }));
const exec = execute_argv as jest.MockedFunction<typeof execute_argv>;

const VIRSH_LIST = [' Id   Name      State', '--------------------------', ' 1    Windows   running', ''].join('\n');
const COMMAND_TOPIC = 'system_agent/nivuus/vm_manager/Windows/command';
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const shutdowns = () => exec.mock.calls.filter(([file, args]) => file === 'virsh' && args.includes('shutdown'));

let client: MockMqttClient;

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => {});
  }
  exec.mockResolvedValue({ stdout: VIRSH_LIST, stderr: '', exitCode: 0 });
  client = new MockMqttClient();
  await client.connect();
  await new VmManager(client, 'vm_manager').start();
});

afterEach(() => jest.restoreAllMocks());

describe('VmManager discovery', () => {
  it('declares the VM state sensor and no power button: powering is the admin-only action', () => {
    const configs = client.publishedMessages.filter((m) => m.topic.startsWith('homeassistant/') && String(m.message));
    expect(configs.map((m) => m.topic)).toEqual(['homeassistant/sensor/nivuus/nivuus_vm_manager_Windows_state/config']);
  });
});

describe('VmManager commands', () => {
  it('ignores a retained STOP', async () => {
    client.simulateMessage(COMMAND_TOPIC, 'STOP', { retain: true });
    await flush();
    expect(shutdowns()).toEqual([]);
  });

  it('runs a live STOP', async () => {
    client.simulateMessage(COMMAND_TOPIC, 'STOP');
    await flush();
    expect(shutdowns()).toHaveLength(1);
  });
});
