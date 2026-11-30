// admin.ups_battery_test starts the quick battery test the UPS button starts. A test on a
// worn battery can drop the load, the server included: the answer says why it did not run.

import { UpsMonitor } from '../../ups/UpsMonitor';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import { execute_argv } from '../../../utils/exec';
import logger from '../../../utils/logger';
import { WizardHandler } from '../../../websocket/WizardHandler';
import { registerAdminHandlers } from '../adminWebSocketHandlers';
import { runNutInstantCommand } from '../../ups/nutInstantCommand';

jest.mock('../../../config', () => ({
  getConfigManager: jest.fn(() => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Test', identifiers: ['nivuus'], manufacturer: 'T', model: 'A', sw_version: '1' },
      // A zero interval turns the periodic battery test off: nothing touches the state file.
      features: { ups_monitor: { enabled: true, update_interval_seconds: 0, battery_test_interval_days: 0, ups_name: 'ups@localhost' } },
    },
  })),
}));

jest.mock('../../../utils/exec', () => ({ execute_argv: jest.fn() }));
const exec = execute_argv as jest.MockedFunction<typeof execute_argv>;
// The test itself goes to upsd over its socket (nutInstantCommand.ts), never through upscmd.
jest.mock('../../ups/nutInstantCommand', () => ({ runNutInstantCommand: jest.fn() }));
const run = runNutInstantCommand as jest.MockedFunction<typeof runNutInstantCommand>;

const LISTED = 'Instant commands supported on UPS [ups]:\n\ntest.battery.start.deep - Start a deep battery test\ntest.battery.start.quick - Start a quick battery test\n';
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const tests = () => run.mock.calls.map(([ups, command]) => [ups, command]);

let client: MockMqttClient;
let wizard: WizardHandler;
let listed: { stdout: string; stderr: string; exitCode: number };
const savedEnv = { ...process.env };

const admin = () =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action: 'ups_battery_test', params: {} }) as Promise<Record<string, unknown>>;

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  process.env.NUT_USERNAME = 'upsmon';
  process.env.NUT_PASSWORD = 'nut-secret-55';
  listed = { stdout: LISTED, stderr: '', exitCode: 0 };
  run.mockReset();
  run.mockResolvedValue(undefined);
  exec.mockReset();
  exec.mockImplementation(async (file, args) => {
    if (file === 'upscmd' && args.includes('-l')) return listed;
    return { stdout: 'ups.status: OL\n', stderr: '', exitCode: 0 };
  });
  client = new MockMqttClient();
  await client.connect();
  const feature = new UpsMonitor(client, 'ups_monitor');
  await feature.start();
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [feature]);
});

afterEach(() => {
  process.env = { ...savedEnv };
  jest.restoreAllMocks();
});

describe('admin.ups_battery_test', () => {
  it('replaces the test button, which the feature no longer declares', () => {
    expect(client.publishedMessages.filter((m) => m.topic.startsWith('homeassistant/button/') && String(m.message))).toEqual([]);
  });

  it('starts the quick test, as the button does, and never answers the NUT password', async () => {
    const answer = await admin();
    expect(answer).toEqual({ ok: true, command: 'test.battery.start.quick' });
    client.simulateMessage('system_agent/nivuus/ups_monitor/command/battery_test', 'TEST');
    await flush();
    expect(tests()).toEqual([['ups@localhost', 'test.battery.start.quick'], ['ups@localhost', 'test.battery.start.quick']]);
    expect(JSON.stringify(answer)).not.toContain('nut-secret-55');
  });

  it('refuses without NUT credentials', async () => {
    delete process.env.NUT_PASSWORD;
    expect(await admin()).toEqual({ ok: false, failed: 'no-credentials' });
    expect(tests()).toEqual([]);
  });

  it('refuses a UPS that offers no quick test (never the deep one)', async () => {
    listed = { stdout: 'test.battery.start.deep - Start a deep battery test\n', stderr: '', exitCode: 0 };
    expect(await admin()).toEqual({ ok: false, failed: 'unsupported', detail: 'ups@localhost' });
    expect(tests()).toEqual([]);
  });

  it('answers upsd\'s message when the UPS refuses', async () => {
    run.mockRejectedValue(new Error('upsd refused INSTCMD: ERR ACCESS-DENIED'));
    expect(await admin()).toEqual({ ok: false, failed: 'upsd', detail: 'upsd refused INSTCMD: ERR ACCESS-DENIED' });
  });

  it('never puts the NUT password on a command line', async () => {
    await admin();
    for (const [, args] of exec.mock.calls) expect(args).not.toContain('nut-secret-55');
  });
});
