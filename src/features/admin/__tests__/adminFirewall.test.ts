// The admin WebSocket actions and the MQTT command topics are two doors to the same
// room: a request gets the same decision, the same firewall-cmd calls and the same
// published state whichever one it came through.

import * as execModule from '../../../utils/exec';
import { FirewallManager } from '../../firewall/FirewallManager';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import logger from '../../../utils/logger';
import { FirewallHost, makeFirewallHost } from '../../firewall/__tests__/firewallHost';
import { WizardHandler } from '../../../websocket/WizardHandler';
import { registerAdminHandlers } from '../adminWebSocketHandlers';

jest.mock('../../../utils/exec');
jest.mock('../../../config', () => ({
  getConfigManager: jest.fn(() => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Nivuus', identifiers: ['nivuus'], manufacturer: 'n', model: 'A', sw_version: '1' },
      features: { firewalld_manager: { enabled: true, update_interval_seconds: 0 } },
      logging: { level: 'info' },
    },
  })),
}));

const mockedExec = execModule as jest.Mocked<typeof execModule>;
const TOPIC = (path: string) => `system_agent/nivuus/firewalld_manager/${path}`;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

let host: FirewallHost;
let client: MockMqttClient;
let feature: FirewallManager;
let wizard: WizardHandler;

const admin = (action: string, params: Record<string, unknown>) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action, params }) as Promise<Record<string, unknown>>;
const published = (path: string) => client.publishedMessages.filter((m) => m.topic === TOPIC(path)).map((m) => String(m.message));
const lastResult = () => JSON.parse(published('last_action/attributes').pop()!).result;

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  host = makeFirewallHost();
  mockedExec.execute_argv.mockImplementation((file: string, args: string[]) => host.exec(file, args));
  client = new MockMqttClient();
  await client.connect();
  feature = new FirewallManager(client as never, 'firewalld_manager');
  await feature.start();
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [feature]);
});

afterEach(async () => {
  await feature.stop();
  jest.restoreAllMocks();
});

const SSH = { kind: 'service', service: 'ssh' };
const FORWARD = { kind: 'forward', port: '3389', protocol: 'tcp', toaddr: '192.168.3.2', toport: '3389' };

describe('admin.firewall_rule', () => {
  it.each([
    ['a forward on the uplink zone', { op: 'add', zone: 'external', rule: FORWARD }],
    ['a service on a zone without interface', { op: 'add', zone: 'trusted', rule: SSH }],
    ['a port out of range', { op: 'add', zone: 'home', rule: { kind: 'port', port: '70000', protocol: 'tcp' } }],
    ['an unknown zone', { op: 'add', zone: 'nowhere', rule: SSH }],
    ['a service on a local zone', { op: 'add', zone: 'home', rule: SSH }],
    ['a removal on the uplink zone', { op: 'remove', zone: 'external', rule: FORWARD }],
  ])('answers %s exactly as the command topic does', async (_label, request) => {
    const answer = await admin('firewall_rule', { id: 'r1', ...request });
    const viaWebSocket = { answer, changes: [...host.changes] };

    host.changes.length = 0;
    client.simulateMessage(TOPIC('rule/set'), JSON.stringify({ id: 'r1', ...request }));
    await flush();

    expect(viaWebSocket).toEqual({ answer: lastResult(), changes: host.changes });
  });

  it('refuses to open the uplink zone and changes nothing', async () => {
    const answer = await admin('firewall_rule', { op: 'add', zone: 'external', rule: FORWARD });
    expect(answer).toMatchObject({ ok: false, failed: 'refused', detail: 'interface-uplink', interface: 'enp1s0' });
    expect(host.changes).toEqual([]);
  });

  it('applies a rule on a local zone and republishes the zone before answering', async () => {
    const before = published('home/services/state').length;
    const answer = await admin('firewall_rule', { op: 'add', zone: 'home', rule: SSH });
    expect(answer).toMatchObject({ ok: true, op: 'add', zone: 'home', rule: SSH });
    expect(host.changes).toEqual([['--permanent', '--zone=home', '--add-service=ssh'], ['--zone=home', '--add-service=ssh']]);
    expect(published('home/services/state').length).toBe(before + 1);
    expect(lastResult()).toEqual(answer);
  });
});

describe('admin.interface_zone', () => {
  it('refuses to move the uplink, and says which interface is in the way', async () => {
    expect(await admin('interface_zone', { interface: 'enp1s0', zone: 'home' }))
      .toEqual({ ok: false, moved: 'enp1s0', zone: 'home', failed: 'refused', detail: 'interface-uplink', interface: 'enp1s0' });
    expect(host.changes).toEqual([]);
    expect(published('enp1s0_zone_select/state').pop()).toBe('external');
  });

  it('refuses to move a local interface next to an uplink', async () => {
    expect(await admin('interface_zone', { interface: 'guestBridge', zone: 'external' }))
      .toMatchObject({ ok: false, failed: 'refused', detail: 'interface-uplink', interface: 'enp1s0' });
    expect(host.changes).toEqual([]);
  });

  it('moves a local interface to a local zone and publishes its new zone', async () => {
    expect(await admin('interface_zone', { interface: 'guestBridge', zone: 'home' })).toEqual({ ok: true, moved: 'guestBridge', zone: 'home' });
    expect(host.changes).toEqual([
      ['--permanent', '--zone=home', '--change-interface=guestBridge'], ['--zone=home', '--change-interface=guestBridge'],
    ]);
    expect(published('guestBridge_zone_select/state').pop()).toBe('home');
  });

  it.each([
    ['an interface the feature does not manage', { interface: 'docker0', zone: 'home' }, 'interface'],
    ['an option-like zone', { interface: 'guestBridge', zone: '--reload' }, 'zone'],
    ['a zone that is not a string', { interface: 'guestBridge', zone: ['home'] }, 'zone'],
  ])('refuses %s as invalid', async (_label, params, detail) => {
    expect(await admin('interface_zone', params)).toMatchObject({ ok: false, failed: 'invalid', detail });
    expect(host.changes).toEqual([]);
  });
});

describe('an agent that does not run the feature', () => {
  it('answers unavailable instead of acting', async () => {
    const bare = new WizardHandler();
    registerAdminHandlers(bare, []);
    const run = (action: string) => bare.handleCommand({ id: 't', type: 'action', feature: 'admin', action, params: {} });
    expect(await run('firewall_rule')).toEqual({ ok: false, failed: 'unavailable', detail: 'firewalld_manager' });
    expect(await run('wifi_delete')).toEqual({ ok: false, failed: 'unavailable', detail: 'hostapd_manager' });
    expect(await run('pppoe_credentials')).toEqual({ ok: false, failed: 'unavailable', detail: 'pppoe_credentials' });
    expect(host.changes).toEqual([]);
  });
});
