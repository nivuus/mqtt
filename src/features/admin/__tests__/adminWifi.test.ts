// The admin Wi-Fi actions run the Wi-Fi feature's own changes: the validation the
// form entities get, the same file edits, and an answer in codes that never carries
// a passphrase.

import * as fs from 'fs';
import { HostapdManager } from '../../wifi/HostapdManager';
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
      features: { hostapd_manager: { enabled: true, update_interval_seconds: 0, config_paths: ['/etc/hostapd/2.4Ghz.conf'] } },
    },
  })),
}));

jest.mock('../../../utils/exec', () => ({ execute_argv: jest.fn() }));
const exec = execute_argv as jest.MockedFunction<typeof execute_argv>;

const HOME_SECRET = 'home-secret-83';
const GUEST_SECRET = 'guest-secret-27';
const RADIO = [
  'interface=wlp11s0', 'driver=nl80211', 'hw_mode=g', 'channel=6',
  'ssid=home', 'bssid=8e:49:e2:71:27:b9', 'bridge=localBridge', 'auth_algs=1', 'wpa=2', 'wpa_key_mgmt=WPA-PSK', 'rsn_pairwise=CCMP',
  `wpa_passphrase=${HOME_SECRET}`,
  'bss=wlp11s1', 'bssid=8e:49:e2:71:27:ba', 'ssid=guests', 'bridge=publicBridge', 'ap_isolate=1', 'auth_algs=1', 'wpa=2',
  'wpa_key_mgmt=WPA-PSK', 'rsn_pairwise=CCMP', `wpa_passphrase=${GUEST_SECRET}`,
  '',
].join('\n');

const TOPIC = (path: string) => `system_agent/nivuus/hostapd_manager/${path}`;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

let radio: string;
let systemctl: string[][];
let hostapdFails: boolean;
let client: MockMqttClient;
let feature: HostapdManager;
let wizard: WizardHandler;

const admin = (action: string, params: Record<string, unknown>) =>
  wizard.handleCommand({ id: 't', type: 'action', feature: 'admin', action, params }) as Promise<Record<string, unknown>>;
const everythingSent = (answer: unknown) => JSON.stringify(answer) + client.publishedMessages.map((m) => String(m.message)).join('\n');
const lastAction = () => String(client.publishedMessages.filter((m) => m.topic === TOPIC('last_action/state')).pop()!.message);

beforeEach(async () => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => logger);
  }
  radio = RADIO;
  systemctl = [];
  hostapdFails = false;
  exec.mockImplementation(async (file, args) => {
    const [program, ...rest] = file === 'sudo' ? args : [file, ...args];
    if (program === 'cat') return { stdout: radio, stderr: '', exitCode: 0 };
    if (program === 'mv') {
      radio = fs.readFileSync(rest[0], 'utf8');
      fs.unlinkSync(rest[0]);
    }
    if (program === 'systemctl') {
      systemctl.push(rest);
      if (hostapdFails) return { stdout: '', stderr: 'Job for hostapd.service failed', exitCode: 1 };
    }
    return { stdout: '', stderr: '', exitCode: 0 };
  });
  client = new MockMqttClient();
  await client.connect();
  feature = new HostapdManager(client, 'hostapd_manager');
  await feature.start();
  wizard = new WizardHandler();
  registerAdminHandlers(wizard, [feature]);
});

afterEach(async () => {
  await feature.stop();
  jest.restoreAllMocks();
});

describe('admin.wifi_create', () => {
  it('adds a BSS, restarts hostapd and answers without the passphrase', async () => {
    const answer = await admin('wifi_create', { ssid: 'party', password: 'party-secret-91', security: 'WPA2-PSK', bridge: 'publicBridge' });
    expect(answer).toEqual({ ok: true, action: 'create', ssid: 'party', applied: 'restart' });
    expect(radio).toContain('\nssid=party\n');
    expect(radio).toContain('\nwpa_passphrase=party-secret-91\n');
    expect(systemctl).toEqual([['restart', 'hostapd']]);
    expect(everythingSent(answer)).not.toContain('party-secret-91');
  });

  it('accepts an SSID in any script, counted in bytes', async () => {
    expect(await admin('wifi_create', { ssid: '客人网络', password: 'party-secret-91', security: 'WPA2-PSK' })).toMatchObject({ ok: true });
    expect(radio).toContain('\nssid=客人网络\n');
    expect(await admin('wifi_create', { ssid: '客'.repeat(11), password: 'party-secret-91', security: 'WPA2-PSK' }))
      .toMatchObject({ ok: false, failed: 'invalid', detail: 'ssid-length' });
  });

  it.each([
    ['a passphrase too short for WPA2', { ssid: 'party', password: 'short', security: 'WPA2-PSK' }, 'invalid', 'password-wpa2'],
    ['a line break in the SSID', { ssid: 'par\nty', password: 'party-secret-91', security: 'WPA2-PSK' }, 'invalid', 'ssid-characters'],
    ['an unknown security type', { ssid: 'party', password: 'party-secret-91', security: 'WEP' }, 'invalid', 'security'],
    ['an SSID that already exists', { ssid: 'guests', password: 'party-secret-91', security: 'WPA2-PSK' }, 'exists', undefined],
    ['a bridge no radio file names', { ssid: 'party', password: 'party-secret-91', security: 'WPA2-PSK', bridge: 'wanBridge' }, 'unknown-bridge', 'wanBridge'],
    ['a password that is not a string', { ssid: 'party', password: 12345678, security: 'WPA2-PSK' }, 'invalid', 'password'],
  ])('refuses %s and writes nothing', async (_label, params, failed, detail) => {
    const answer = await admin('wifi_create', params);
    expect(answer).toMatchObject({ ok: false, failed, ...(detail && { detail }) });
    expect(radio).toBe(RADIO);
    expect(systemctl).toEqual([]);
  });

  it('refuses what the add form refuses, with the same report on the last-action sensor', async () => {
    await admin('wifi_create', { ssid: 'party', password: 'short', security: 'WPA2-PSK' });
    const viaWebSocket = lastAction();
    for (const [field, value] of [['new_ssid_input', 'party'], ['new_password_input', 'short'], ['new_security_select', 'WPA2-PSK']]) {
      client.simulateMessage(TOPIC(`${field}/set`), value);
    }
    client.simulateMessage(TOPIC('command/add_hotspot'), 'ADD_HOTSPOT');
    await flush();
    expect(lastAction()).toBe(viaWebSocket);
    expect(viaWebSocket).toMatch(/^Validation error: /);
    expect(radio).toBe(RADIO);
  });

  it('says so when the file was written but hostapd did not take it', async () => {
    hostapdFails = true;
    expect(await admin('wifi_create', { ssid: 'party', password: 'party-secret-91', security: 'WPA2-PSK' }))
      .toMatchObject({ ok: false, action: 'create', failed: 'apply' });
    expect(radio).toContain('\nssid=party\n');
  });
});

describe('admin.wifi_update', () => {
  it('renames a network and keeps its passphrase', async () => {
    const answer = await admin('wifi_update', { ssid: 'guests', new_ssid: 'visitors' });
    expect(answer).toEqual({ ok: true, action: 'update', ssid: 'guests', applied: 'reload' });
    expect(radio).toContain('\nssid=visitors\n');
    expect(radio).toContain(`\nwpa_passphrase=${GUEST_SECRET}\n`);
    expect(JSON.stringify(answer)).not.toContain(GUEST_SECRET);
    // The guests' own passphrase is published for the wall tablets, on the guest attributes alone.
    const carrying = client.publishedMessages.filter((m) => String(m.message).includes(GUEST_SECRET));
    expect(new Set(carrying.map((m) => m.topic))).toEqual(new Set([TOPIC('guest/attributes')]));
  });

  it('changes the passphrase alone, and an empty one keeps the stored passphrase', async () => {
    expect(await admin('wifi_update', { ssid: 'guests', password: 'new-guest-secret-5' })).toMatchObject({ ok: true });
    expect(radio).toContain('\nwpa_passphrase=new-guest-secret-5\n');
    expect(await admin('wifi_update', { ssid: 'guests', new_ssid: 'visitors', password: '' })).toMatchObject({ ok: true });
    expect(radio).toContain('\nwpa_passphrase=new-guest-secret-5\n');
  });

  it.each([
    ['a network that does not exist', { ssid: 'nobody', new_ssid: 'x' }, 'unknown-network'],
    ['a rename onto an existing network', { ssid: 'guests', new_ssid: 'home' }, 'exists'],
    ['no change at all', { ssid: 'guests' }, 'no-change'],
    ['a passphrase a WPA2 client cannot use', { ssid: 'guests', password: 'mot de passe en français' }, 'invalid'],
  ])('refuses %s and writes nothing', async (_label, params, failed) => {
    expect(await admin('wifi_update', params)).toMatchObject({ ok: false, action: 'update', failed });
    expect(radio).toBe(RADIO);
    expect(systemctl).toEqual([]);
  });
});

describe('admin.wifi_update: hidden, isolated, bands', () => {
  it('hides a network and lets its clients see each other, with a reload', async () => {
    expect(await admin('wifi_update', { ssid: 'guests', hidden: true, isolated: false })).toMatchObject({ ok: true, applied: 'reload' });
    expect(radio).toContain('ssid=guests\nignore_broadcast_ssid=1\n');
    expect(radio).toContain('ap_isolate=0');
    expect(systemctl).toEqual([['reload', 'hostapd']]);
    const status = client.publishedMessages.filter((m) => m.topic.endsWith('/status/attributes')).map((m) => JSON.parse(String(m.message)));
    expect(status).toContainEqual({ hidden: true, isolated: false, bands: ['2.4'], main: false });
  });

  it('refuses a flag that is not a boolean, and a band no radio has', async () => {
    expect(await admin('wifi_update', { ssid: 'guests', hidden: 'yes' })).toMatchObject({ ok: false, failed: 'invalid', detail: 'hidden' });
    expect(await admin('wifi_update', { ssid: 'guests', bands: ['6'] })).toMatchObject({ ok: false, failed: 'invalid', detail: 'bands' });
    expect(await admin('wifi_update', { ssid: 'guests', bands: ['5'] })).toMatchObject({ ok: false, failed: 'invalid', detail: 'bands' });
    expect(radio).toBe(RADIO);
    expect(systemctl).toEqual([]);
  });

  it('keeps a radio main network on its radio', async () => {
    expect(await admin('wifi_update', { ssid: 'home', bands: [] })).toMatchObject({ ok: false, failed: 'invalid', detail: 'bands' });
    expect(radio).toBe(RADIO);
  });
});

describe('admin.wifi_radio', () => {
  it('never touches the 2.4 GHz radio, and says when there is no 5 GHz one', async () => {
    expect(await admin('wifi_radio', { band: '2.4', channel: 1, width: 20 })).toMatchObject({ ok: false, failed: 'band-locked' });
    expect(await admin('wifi_radio', { band: '5', channel: 36, width: 80 })).toMatchObject({ ok: false, failed: 'no-config' });
    expect(await admin('wifi_radio', { band: '5', channel: '36', width: 80 })).toMatchObject({ ok: false, failed: 'invalid', detail: 'channel' });
    expect(radio).toBe(RADIO);
    expect(systemctl).toEqual([]);
  });
});

describe('admin.wifi_delete', () => {
  it('removes a secondary network and restarts hostapd', async () => {
    expect(await admin('wifi_delete', { ssid: 'guests' })).toEqual({ ok: true, action: 'delete', ssid: 'guests', applied: 'restart' });
    expect(radio).not.toContain('ssid=guests');
    expect(radio).toContain('\nssid=home\n');
    expect(systemctl).toEqual([['restart', 'hostapd']]);
  });

  it.each([
    ['a radio\'s main network', 'home', 'primary'],
    ['a network that does not exist', 'nobody', 'unknown-network'],
  ])('refuses to delete %s', async (_label, ssid, failed) => {
    expect(await admin('wifi_delete', { ssid })).toMatchObject({ ok: false, action: 'delete', failed });
    expect(radio).toBe(RADIO);
  });
});

describe('two changes at once', () => {
  it('are applied one after the other, each on the file the previous one left', async () => {
    const answers = await Promise.all([
      admin('wifi_create', { ssid: 'party', password: 'party-secret-91', security: 'WPA2-PSK' }),
      admin('wifi_update', { ssid: 'guests', new_ssid: 'visitors' }),
    ]);
    expect(answers.map((a) => a.ok)).toEqual([true, true]);
    expect(radio).toContain('\nssid=party\n');
    expect(radio).toContain('\nssid=visitors\n');
  });
});

describe('admin.wifi_reload', () => {
  it('replaces the reload button, which the feature no longer declares', () => {
    expect(client.publishedMessages.filter((m) => /reload_hostapd/.test(m.topic) && String(m.message))).toEqual([]);
  });

  it('reloads hostapd as the reload button does, and reports it on the last-action sensor', async () => {
    expect(await admin('wifi_reload', {})).toEqual({ ok: true, applied: 'reload' });
    client.simulateMessage(TOPIC('command/reload_hostapd'), 'RELOAD_HOSTAPD');
    await flush();
    expect(systemctl).toEqual([['reload', 'hostapd'], ['reload', 'hostapd']]);
    expect(lastAction()).toBe('Reload: done (hostapd reloaded)');
  });

  it('answers systemd\'s message when hostapd refuses', async () => {
    hostapdFails = true;
    expect(await admin('wifi_reload', {})).toEqual({
      ok: false, failed: 'reload', detail: 'systemctl reload hostapd failed: Job for hostapd.service failed',
    });
  });

  it('waits for a change in progress instead of reloading half-written files', async () => {
    await Promise.all([
      admin('wifi_update', { ssid: 'guests', new_ssid: 'visitors' }),
      admin('wifi_reload', {}),
    ]);
    // The update's reload, then the requested one: never interleaved with the rewrite.
    expect(systemctl).toEqual([['reload', 'hostapd'], ['reload', 'hostapd']]);
    expect(radio).toContain('\nssid=visitors\n');
  });
});
