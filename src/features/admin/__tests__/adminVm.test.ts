// admin.vm_command powers a VM through the method its MQTT buttons use: the same name
// validation, the same virsh argv (ACPI for stop and restart), and virsh's own message
// when it fails.

import { VmManager } from '../../vm/VmManager';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import { execute_argv } from '../../../utils/exec';
import logger from '../../../utils/logger';
import { WizardHandler } from '../../../websocket/WizardHandler';
import { registerAdminHandlers } from '../adminWebSocketHandlers';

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
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const lifecycle = () => exec.mock.calls
  .filter(([file, args]) => file === 'virsh' && !args.includes('list'))
  .map(([, args]) => args);

let client: MockMqttClient;
let wizard: WizardHandler;
let virshRefuses: string | null;

const admin = (params: Record<string, unknown>) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action: 'vm_command', params }) as Promise<Record<string, unknown>>;

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  virshRefuses = null;
  exec.mockReset();
  exec.mockImplementation(async (_file, args) => {
    if (args.includes('list')) return { stdout: VIRSH_LIST, stderr: '', exitCode: 0 };
    return virshRefuses ? { stdout: '', stderr: virshRefuses, exitCode: 1 } : { stdout: 'Domain is being shutdown', stderr: '', exitCode: 0 };
  });
  client = new MockMqttClient();
  await client.connect();
  const feature = new VmManager(client, 'vm_manager');
  await feature.start();
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [feature]);
});

afterEach(() => jest.restoreAllMocks());

describe('admin.vm_command', () => {
  it('runs the virsh call the MQTT button runs', async () => {
    expect(await admin({ vm: 'Windows', command: 'stop' })).toEqual({ ok: true, vm: 'Windows', command: 'stop' });
    client.simulateMessage('system_agent/nivuus/vm_manager/Windows/command', 'STOP');
    await flush();
    const acpiShutdown = ['-c', 'qemu:///system', 'shutdown', '--mode', 'acpi', 'Windows'];
    expect(lifecycle()).toEqual([acpiShutdown, acpiShutdown]);
  });

  it.each([['start', 'start'], ['restart', 'reboot']])('%s runs virsh %s', async (command, subcommand) => {
    expect(await admin({ vm: 'Windows', command })).toMatchObject({ ok: true });
    expect(lifecycle()[0]).toContain(subcommand);
  });

  it('answers virsh\'s own message when it refuses', async () => {
    virshRefuses = 'error: Requested operation is not valid: domain is already running';
    expect(await admin({ vm: 'Windows', command: 'start' })).toEqual({
      ok: false, failed: 'virsh',
      detail: 'virsh start Windows failed: error: Requested operation is not valid: domain is already running',
    });
  });

  it.each([
    ['a VM name that could reach a shell', { vm: 'Windows;reboot', command: 'start' }, 'vm'],
    ['a command the buttons do not offer', { vm: 'Windows', command: 'force_stop' }, 'command'],
    ['a command in capitals (the MQTT payload, not the action\'s)', { vm: 'Windows', command: 'STOP' }, 'command'],
    ['no command', { vm: 'Windows' }, 'command'],
    ['a name that is not a string', { vm: 3, command: 'start' }, 'vm'],
  ])('refuses %s and runs nothing', async (_label, params, detail) => {
    expect(await admin(params)).toEqual({ ok: false, failed: 'invalid', detail });
    expect(lifecycle()).toEqual([]);
  });
});
