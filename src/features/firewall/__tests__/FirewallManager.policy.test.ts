// What one MQTT message may change in the firewall. Whoever can publish on the
// command topics reaches these handlers, so the agent itself refuses to open a
// zone it cannot prove local, to move an uplink, and to replay a retained order.

import * as execModule from '../../../utils/exec';
import { FirewallManager } from '../FirewallManager';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import logger from '../../../utils/logger';
import { FirewallHost, makeFirewallHost } from './firewallHost';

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
});

afterEach(async () => {
  await feature.stop();
  jest.restoreAllMocks();
});

const lastResult = () => {
  const answers = client.publishedMessages.filter((m) => m.topic === TOPIC('last_action/attributes'));
  return JSON.parse(String(answers[answers.length - 1].message)).result;
};
const lastState = (path: string) => {
  const states = client.publishedMessages.filter((m) => m.topic === TOPIC(path));
  return String(states[states.length - 1].message);
};

async function sendRule(op: string, zone: string, rule: object, opts: { retain?: boolean } = {}): Promise<void> {
  client.simulateMessage(TOPIC('rule/set'), JSON.stringify({ id: 'r1', op, zone, rule }), opts);
  await flush();
}

const FORWARD = { kind: 'forward', port: '3389', protocol: 'tcp', toaddr: '192.168.3.2', toport: '3389' };
const SSH = { kind: 'service', service: 'ssh' };

describe('rule/set', () => {
  it.each([
    ['a forward on the uplink zone', 'external', FORWARD, 'interface-uplink', 'enp1s0'],
    ['a service on the VPN zone', 'vpn', SSH, 'interface-uplink', 'tun0'],
    ['a service on a zone with an unaddressed interface', 'internal', SSH, 'interface-unaddressed', 'enp3s0'],
    ['a service on a zone without interface', 'trusted', SSH, 'zone-inactive', undefined],
  ])('refuses to add %s', async (_label, zone, rule, detail, iface) => {
    await sendRule('add', zone, rule);
    expect(host.changes).toEqual([]);
    expect(lastResult()).toEqual({ id: 'r1', op: 'add', zone, rule, ok: false, failed: 'refused', detail, ...(iface && { interface: iface }) });
    expect(lastState('last_action/state')).toBe('error');
  });

  it('adds a rule to a zone that only holds local interfaces', async () => {
    await sendRule('add', 'home', SSH);
    expect(host.changes).toEqual([
      ['--permanent', '--zone=home', '--add-service=ssh'],
      ['--zone=home', '--add-service=ssh'],
    ]);
    expect(lastResult()).toMatchObject({ id: 'r1', ok: true });
  });

  it('still removes a rule from the uplink zone: closing never opens it', async () => {
    await sendRule('remove', 'external', FORWARD);
    expect(host.changes.map((c) => c[c.length - 1])).toEqual([
      '--remove-forward-port=port=3389:proto=tcp:toport=3389:toaddr=192.168.3.2',
      '--remove-forward-port=port=3389:proto=tcp:toport=3389:toaddr=192.168.3.2',
    ]);
  });

  it('refuses every addition when interfaces and routes cannot be read', async () => {
    host.ipFails = true;
    await sendRule('add', 'home', SSH);
    expect(host.changes).toEqual([]);
    expect(lastResult()).toMatchObject({ ok: false, failed: 'refused', detail: 'network-unreadable' });
  });

  it('ignores a retained command, which the broker replays on every reconnection', async () => {
    await sendRule('add', 'home', SSH, { retain: true });
    expect(host.changes).toEqual([]);
    expect(lastResult()).toBeNull();
  });
});

describe('interface zone select', () => {
  async function move(iface: string, zone: string, opts: { retain?: boolean } = {}): Promise<void> {
    client.simulateMessage(TOPIC(`${iface}_zone_select/set`), zone, opts);
    await flush();
  }

  it.each([
    ['the uplink to an accept-all zone', 'enp1s0', 'trusted', 'interface-uplink', 'enp1s0'],
    ['the uplink to a local zone', 'enp1s0', 'home', 'interface-uplink', 'enp1s0'],
    ['a local bridge to a zone without interface', 'guestBridge', 'trusted', 'zone-inactive', undefined],
    ['a local bridge to the uplink zone', 'guestBridge', 'external', 'interface-uplink', 'enp1s0'],
  ])('refuses to move %s', async (_label, iface, zone, detail, culprit) => {
    const before = lastState(`${iface}_zone_select/state`);
    await move(iface, zone);
    expect(host.changes).toEqual([]);
    expect(lastResult()).toEqual({ id: '', ok: false, failed: 'refused', detail, ...(culprit && { interface: culprit }) });
    expect(lastState(`${iface}_zone_select/state`)).toBe(before);
  });

  it('moves a local bridge between zones that only hold local interfaces', async () => {
    await move('guestBridge', 'home');
    expect(host.changes).toEqual([
      ['--permanent', '--zone=home', '--change-interface=guestBridge'],
      ['--zone=home', '--change-interface=guestBridge'],
    ]);
    expect(lastState('guestBridge_zone_select/state')).toBe('home');
  });

  it('ignores a retained selection', async () => {
    await move('guestBridge', 'home', { retain: true });
    expect(host.changes).toEqual([]);
  });
});
