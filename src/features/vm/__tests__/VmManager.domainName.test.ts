// src/features/vm/__tests__/VmManager.domainName.test.ts
//
// A VM command names the VM by its object id (the MQTT topic segment, and what the admin
// action and the "Serveur" dashboard read off the entity), not by its libvirt domain name.
// The two differ as soon as the name holds a character outside [a-zA-Z0-9_-]: "win-10.vm"
// has the object id "win-10_vm". virsh must receive the domain name.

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

const VIRSH_LIST = [
  ' Id   Name        State',
  '-----------------------------',
  ' 1    win-10.vm   running',
  ' -    Windows     shut off',
  '',
].join('\n');
const STATE_TOPIC = 'system_agent/nivuus/vm_manager/win-10_vm/state';
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const lifecycle = () => exec.mock.calls
  .filter(([file, args]) => file === 'virsh' && !args.includes('list'))
  .map(([, args]) => args);

let client: MockMqttClient;
let feature: VmManager;

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  exec.mockReset();
  exec.mockImplementation(async (_file, args) => (args.includes('list')
    ? { stdout: VIRSH_LIST, stderr: '', exitCode: 0 }
    : { stdout: 'Domain is being shutdown', stderr: '', exitCode: 0 }));
  client = new MockMqttClient();
  await client.connect();
  feature = new VmManager(client, 'vm_manager');
  await feature.start();
});

afterEach(() => jest.restoreAllMocks());

describe('VmManager commands address the libvirt domain, not the object id', () => {
  it('runs virsh on the domain name for a command on the object id topic', async () => {
    client.simulateMessage('system_agent/nivuus/vm_manager/win-10_vm/command', 'STOP');
    await flush();
    expect(lifecycle()).toEqual([['-c', 'qemu:///system', 'shutdown', '--mode', 'acpi', 'win-10.vm']]);
  });

  it('publishes the real state of the VM after the command, not not_found', async () => {
    client.publishedMessages.length = 0;
    expect(await feature.runCommand('win-10_vm', 'stop')).toMatchObject({ ok: true });
    const states = client.publishedMessages.filter((m) => m.topic === STATE_TOPIC).map((m) => String(m.message));
    expect(states).toEqual(['running']);
  });

  it('refuses an object id that names no VM, without calling virsh nor publishing a state', async () => {
    client.publishedMessages.length = 0;
    expect(await feature.runCommand('win-10.vm', 'stop')).toEqual({ ok: false, failed: 'unknown-vm', detail: 'win-10.vm' });
    expect(await feature.runCommand('Linux', 'start')).toEqual({ ok: false, failed: 'unknown-vm', detail: 'Linux' });
    expect(lifecycle()).toEqual([]);
    expect(client.publishedMessages.filter((m) => m.topic.endsWith('/state'))).toEqual([]);
  });

  it('answers virsh unreadable without running the command', async () => {
    exec.mockImplementation(async () => ({ stdout: '', stderr: 'error: failed to connect to the hypervisor', exitCode: 1 }));
    expect(await feature.runCommand('win-10_vm', 'stop')).toMatchObject({ ok: false, failed: 'virsh' });
    expect(lifecycle()).toEqual([]);
  });

  it('refuses an object id two VMs share, rather than acting on whichever virsh lists first', async () => {
    exec.mockImplementation(async (_file, args) => (args.includes('list')
      ? { stdout: [' Id   Name   State', '------------------------', ' 1    a.b    running', ' 2    a_b    running', ''].join('\n'), stderr: '', exitCode: 0 }
      : { stdout: '', stderr: '', exitCode: 0 }));
    expect(await feature.runCommand('a_b', 'stop')).toEqual({ ok: false, failed: 'unknown-vm', detail: 'a_b' });
    expect(lifecycle()).toEqual([]);
  });
});
