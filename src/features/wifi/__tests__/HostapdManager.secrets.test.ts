// src/features/wifi/__tests__/HostapdManager.secrets.test.ts
//
// A Wi-Fi passphrase never leaves the host. Published as a retained state it
// was readable by every broker account allowed on the agent's tree and by every
// Home Assistant account, and it stayed in the recorder's history. The password
// entities are write-only: a typed value is staged, an empty one keeps the
// stored passphrase.

import * as fs from 'fs';
import { HostapdManager } from '../HostapdManager';
import { MockMqttClient } from '../../../mqtt/__tests__/mocks/MockMqttClient';
import { execute_argv } from '../../../utils/exec';
import logger from '../../../utils/logger';

const RADIO_FILE = '/etc/hostapd/2.4Ghz.conf';

jest.mock('../../../config', () => ({
  getConfigManager: jest.fn(() => ({
    config: {
      mqtt: { host: 'localhost', port: 1883, base_topic: 'system_agent' },
      device_info: { name: 'Test', identifiers: ['nivuus'], manufacturer: 'T', model: 'A', sw_version: '1' },
      features: { hostapd_manager: { enabled: true, update_interval_seconds: 0, config_paths: ['/etc/hostapd/2.4Ghz.conf'] } },
    },
  })),
}));

jest.mock('../../../utils/exec', () => ({ execute_argv: jest.fn() }));
const exec = execute_argv as jest.MockedFunction<typeof execute_argv>;

const HOME_SECRET = 'home-secret-83';
const GUEST_SECRET = 'guest-secret-27';

const RADIO = [
  'ctrl_interface=/var/run/hostapd',
  'interface=wlp11s0',
  'driver=nl80211',
  'hw_mode=g',
  'channel=6',
  'ssid=home',
  'bssid=8e:49:e2:71:27:b9',
  'bridge=localBridge',
  'auth_algs=1',
  'wpa=2',
  'wpa_key_mgmt=WPA-PSK',
  'rsn_pairwise=CCMP',
  `wpa_passphrase=${HOME_SECRET}`,
  'bss=wlp11s1',
  'bssid=8e:49:e2:71:27:ba',
  'ssid=guests',
  'bridge=publicBridge',
  'ap_isolate=1',
  'auth_algs=1',
  'wpa=2',
  'wpa_key_mgmt=WPA-PSK',
  'rsn_pairwise=CCMP',
  `wpa_passphrase=${GUEST_SECRET}`,
  'ctrl_interface=/var/run/hostapd',
  '',
].join('\n');

const TOPIC = (path: string) => `system_agent/nivuus/hostapd_manager/${path}`;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/** The hostapd file as the feature left it; `sudo mv <temp> <file>` is played in memory. */
let radio: string;
let client: MockMqttClient;
let feature: HostapdManager;

const GUEST_DISCOVERY_TOPIC = 'homeassistant/sensor/nivuus/nivuus_hostapd_manager_guest_wifi/config';
const discoveryPayloads = () => client.publishedMessages
  .filter((m) => m.topic.startsWith('homeassistant/') && String(m.message) !== '')
  .map((m) => JSON.parse(String(m.message)));
const payloads = () => client.publishedMessages.map((m) => String(m.message));
const leaks = (...secrets: string[]) => payloads().filter((p) => secrets.some((s) => p.includes(s)));
const statesOn = (path: string) => client.publishedMessages.filter((m) => m.topic === TOPIC(path));
const send = async (path: string, payload: string, opts: { retain?: boolean } = {}) => {
  client.simulateMessage(TOPIC(path), payload, opts);
  await flush();
};

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  radio = RADIO;
  exec.mockImplementation(async (file, args) => {
    const [program, ...rest] = file === 'sudo' ? args : [file, ...args];
    if (program === 'cat') return { stdout: radio, stderr: '', exitCode: 0 };
    if (program === 'mv') {
      radio = fs.readFileSync(rest[0], 'utf8');
      fs.unlinkSync(rest[0]);
    }
    return { stdout: '', stderr: '', exitCode: 0 };
  });
  client = new MockMqttClient();
  await client.connect();
  feature = new HostapdManager(client, 'hostapd_manager');
  await feature.start();
});

afterEach(async () => {
  await feature.stop();
  jest.restoreAllMocks();
});

describe('HostapdManager never publishes a passphrase', () => {
  it('publishes the home passphrase nowhere, and the guest one only as the retained guest attributes', () => {
    expect(leaks(HOME_SECRET)).toEqual([]);
    const carrying = client.publishedMessages.filter((m) => String(m.message).includes(GUEST_SECRET));
    expect(carrying.length).toBeGreaterThan(0);
    expect(new Set(carrying.map((m) => m.topic))).toEqual(new Set([TOPIC('guest/attributes')]));
    expect(carrying.every((m) => m.options?.retain === true)).toBe(true);
    expect(String(carrying.pop()!.message)).toBe('{"ssid":"guests","password":"guest-secret-27","security":"WPA","hidden":false}');
    expect(String(statesOn('guest/state').pop()!.message)).toBe('guests');
    expect(discoveryPayloads()).toContainEqual(expect.objectContaining({
      unique_id: 'nivuus_hostapd_manager_guest_wifi', default_entity_id: 'sensor.nivuus_guest_wifi',
    }));
  });

  it('overwrites the retained password states of every network', () => {
    for (const id of [1, 2]) {
      const states = statesOn(`network_${id}/password/state`);
      expect(states.length).toBeGreaterThan(0);
      expect(new Set(states.map((m) => `${String(m.message)} retain=${m.options?.retain}`))).toEqual(new Set(['{"value":""} retain=true']));
    }
    expect(String(statesOn('network_1/name/state').pop()!.message)).toBe('{"value":"home"}');
  });

  it('adding a second guest SSID withdraws the guest entity and clears its retained data', async () => {
    await send('new_ssid_input/set', 'party');
    await send('new_password_input/set', 'party-secret-91');
    await send('new_security_select/set', 'WPA2-PSK');
    await send('new_bridge_select/set', 'publicBridge');
    await send('command/add_hotspot', 'ADD_HOTSPOT');
    const discovery = client.publishedMessages.filter((m) => m.topic === GUEST_DISCOVERY_TOPIC);
    expect(discovery.length).toBeGreaterThan(0);
    for (const last of [discovery.pop()!, statesOn('guest/attributes').pop()!, statesOn('guest/state').pop()!]) {
      expect(String(last.message)).toBe('');
      expect(last.options?.retain).toBe(true);
    }
    expect(leaks('party-secret-91')).toEqual([]);
  });

  it('same SSID on localBridge and publicBridge never yields the localBridge passphrase', async () => {
    await feature.stop();
    radio = RADIO.replace('ssid=guests', 'ssid=home');
    client = new MockMqttClient();
    await client.connect();
    feature = new HostapdManager(client, 'hostapd_manager');
    await feature.start();
    expect(leaks(HOME_SECRET, GUEST_SECRET)).toEqual([]);
    expect(statesOn('guest/attributes').every((m) => String(m.message) === '')).toBe(true);
    expect(String(client.publishedMessages.filter((m) => m.topic === GUEST_DISCOVERY_TOPIC).pop()!.message)).toBe('');
  });

  it('does not echo a passphrase typed for an existing network, and applies it', async () => {
    await send('network_1/password/set', 'typed-secret-55');
    await send('network_1/command/apply', 'APPLY');
    expect(leaks('typed-secret-55', HOME_SECRET)).toEqual([]);
    expect(radio).toContain('\nwpa_passphrase=typed-secret-55\n');
    expect(radio).toContain(`\nwpa_passphrase=${GUEST_SECRET}\n`);
  });

  it('keeps the stored passphrase when only the SSID changes', async () => {
    await send('network_1/name/set', 'maison');
    await send('network_1/command/apply', 'APPLY');
    expect(radio).toContain('\nssid=maison\n');
    expect(radio).toContain(`\nwpa_passphrase=${HOME_SECRET}\n`);
  });

  it('keeps the stored passphrase when the password field is sent empty', async () => {
    await send('network_1/name/set', 'maison');
    await send('network_1/password/set', '');
    await send('network_1/command/apply', 'APPLY');
    expect(radio).toContain('\nssid=maison\n');
    expect(radio).toContain(`\nwpa_passphrase=${HOME_SECRET}\n`);
  });

  it('does not echo the passphrase of the add-network form, and writes it', async () => {
    await send('new_ssid_input/set', 'party');
    await send('new_password_input/set', 'party-secret-91');
    await send('new_security_select/set', 'WPA2-PSK');
    await send('new_bridge_select/set', 'publicBridge');
    expect(leaks('party-secret-91')).toEqual([]);
    await send('command/add_hotspot', 'ADD_HOTSPOT');
    expect(leaks('party-secret-91')).toEqual([]);
    expect(radio).toContain('\nssid=party\n');
    expect(radio).toContain('\nwpa_passphrase=party-secret-91\n');
  });
});

describe('HostapdManager commands', () => {
  it.each([
    ['delete', 'network_2/command/delete', 'DELETE'],
    ['apply', 'network_2/command/apply', 'APPLY'],
    ['reload', 'command/reload_hostapd', 'RELOAD_HOSTAPD'],
  ])('ignores a retained %s', async (_label, path, payload) => {
    await send('network_2/name/set', 'visitors');
    exec.mockClear();
    await send(path, payload, { retain: true });
    expect(radio).toBe(RADIO);
    expect(exec.mock.calls.filter(([file]) => file === 'sudo')).toEqual([]);
  });
});
