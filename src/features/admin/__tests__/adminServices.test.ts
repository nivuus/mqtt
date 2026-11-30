// admin.restart_service restarts a watched unit through the feature the restart button
// uses, and only a watched unit. Restarting docker, firewalld or NetworkManager takes the
// household off line: no Home Assistant user but an administrator may ask for it.

import { SystemdServices } from '../../services/SystemdServices';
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
      features: { systemd_services: { enabled: true, update_interval_seconds: 0 } },
    },
  })),
}));

jest.mock('../../../utils/exec', () => ({ execute_argv: jest.fn() }));
const exec = execute_argv as jest.MockedFunction<typeof execute_argv>;

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const restarts = () => exec.mock.calls.filter(([, args]) => args.includes('restart')).map(([file, args]) => [file, ...args]);

let client: MockMqttClient;
let wizard: WizardHandler;
let restartFails: boolean;

const admin = (action: string, params: Record<string, unknown> = {}) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action, params }) as Promise<Record<string, unknown>>;

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  restartFails = true;
  exec.mockReset();
  exec.mockImplementation(async (_file, args) => {
    if (!args.includes('restart')) return { stdout: 'active\n', stderr: '', exitCode: 0 };
    return restartFails ? { stdout: '', stderr: 'Job for NetworkManager.service failed', exitCode: 1 } : { stdout: '', stderr: '', exitCode: 0 };
  });
  client = new MockMqttClient();
  await client.connect();
  const feature = new SystemdServices(client, 'systemd_services');
  await feature.start();
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [feature]);
});

afterEach(() => jest.restoreAllMocks());

describe('admin.restart_service', () => {
  it('restarts the unit named by its topic id, as the restart button does', async () => {
    restartFails = false;
    expect(await admin('restart_service', { service: 'networkmanager' })).toEqual({ ok: true, service: 'NetworkManager' });
    client.simulateMessage('system_agent/nivuus/systemd_services/networkmanager/restart', 'PRESS');
    await new Promise((r) => setTimeout(r, 2100));
    expect(restarts()).toEqual([
      ['sudo', 'systemctl', 'restart', 'NetworkManager.service'],
      ['sudo', 'systemctl', 'restart', 'NetworkManager.service'],
    ]);
  }, 10000);

  it('answers systemd\'s own message when the restart fails', async () => {
    expect(await admin('restart_service', { service: 'networkmanager' }))
      .toEqual({ ok: false, failed: 'restart', detail: 'Job for NetworkManager.service failed' });
  });

  it.each([
    ['a unit this agent does not watch', { service: 'sshd' }, 'unknown-service', 'sshd'],
    ['the unit\'s own name instead of its id', { service: 'NetworkManager' }, 'unknown-service', 'NetworkManager'],
    ['a name that is not a string', { service: 7 }, 'invalid', 'service'],
    ['no name', {}, 'invalid', 'service'],
  ])('refuses %s and restarts nothing', async (_label, params, failed, detail) => {
    expect(await admin('restart_service', params)).toEqual({ ok: false, failed, detail });
    await flush();
    expect(restarts()).toEqual([]);
  });
});

describe('admin host actions on an agent without the feature', () => {
  it.each([
    ['restart_service', { service: 'docker' }, 'systemd_services'],
    ['vm_command', { vm: 'Windows', command: 'start' }, 'vm_manager'],
    ['wifi_reload', {}, 'hostapd_manager'],
    ['guest_vpn', { enabled: true }, 'guest_vpn'],
    ['ups_battery_test', {}, 'ups_monitor'],
  ])('%s answers which feature is not enabled', async (action, params, feature) => {
    const bare = new WizardHandler();
    registerAdminHandlers(bare, []);
    expect(await bare.handleCommand({ id: 't', type: 'action', feature: 'admin', action, params }))
      .toEqual({ ok: false, failed: 'unavailable', detail: feature });
  });
});
