// src/features/wifi/__tests__/networkSettings.test.ts

import { parseNetworkConfig } from '../hostapdConfigText';
import { appendNetwork, networkSection, radioBand, setNetworkFlags } from '../networkSettings';

// The shape of the two server files (2026-12-05), secrets and BSSIDs replaced.
const radio = (iface: string, mode: string) => [
  'ctrl_interface=/var/run/hostapd',
  `interface=${iface}0`,
  'driver=nl80211',
  `hw_mode=${mode}`,
  'channel=6',
  'ssid=home',
  'bssid=02:00:00:00:00:01',
  'bridge=localBridge',
  'wpa=2',
  'wpa_key_mgmt=WPA-PSK SAE',
  'wpa_passphrase=home-secret',
  `bss=${iface}1`,
  'bssid=02:00:00:00:00:02',
  'ssid=guests',
  'bridge=publicBridge',
  'ap_isolate=1',
  'wpa=2',
  'wpa_key_mgmt=WPA-PSK',
  'wpa_passphrase=guest-secret',
  'access_network_type=1',
  'ctrl_interface=/var/run/hostapd',
  '',
].join('\n');
const TWO = radio('wlp11s', 'g');
const FIVE = radio('wlp10s', 'a');

describe('the band of a radio file', () => {
  it('comes from hw_mode, not from the file name', () => {
    expect(radioBand(TWO)).toBe('2.4');
    expect(radioBand(FIVE)).toBe('5');
    expect(radioBand('interface=x\nssid=y\n')).toBeUndefined();
  });
});

describe('hiding a network and isolating its clients', () => {
  it('reads ap_isolate as isolated', () => {
    const n = parseNetworkConfig(TWO, 'f');
    expect(n.get('guests')!.isolated).toBe(true);
    expect(n.get('home')!.isolated).toBe(false);
  });

  it('sets both flags in that network only, once each', () => {
    const out = setNetworkFlags(TWO, 'guests', { hidden: true, isolated: false });
    const n = parseNetworkConfig(out, 'f');
    expect(n.get('guests')).toMatchObject({ hidden: true, isolated: false });
    expect(n.get('home')).toMatchObject({ hidden: false, isolated: false });
    expect(out.match(/ap_isolate=/g)).toHaveLength(1);
    // A new line goes after the ssid; the existing ap_isolate line keeps its place.
    expect(out).toContain('ssid=guests\nignore_broadcast_ssid=1\nbridge=publicBridge\nap_isolate=0\n');
  });

  it('changes only the flags it is given', () => {
    const out = setNetworkFlags(TWO, 'home', { hidden: true });
    expect(parseNetworkConfig(out, 'f').get('home')).toMatchObject({ hidden: true, isolated: false });
    expect(parseNetworkConfig(out, 'f').get('guests')!.isolated).toBe(true);
  });

  it('refuses an unknown network', () => {
    expect(() => setNetworkFlags(TWO, 'nope', { hidden: true })).toThrow(/not found/);
  });
});

describe('carrying a network on another radio', () => {
  it('copies its policy, security and flags, never its interface or BSSID', () => {
    const settings = networkSection(setNetworkFlags(FIVE, 'guests', { hidden: true }), 'guests');
    expect(settings).toEqual(expect.arrayContaining([
      'ssid=guests', 'bridge=publicBridge', 'ap_isolate=1', 'ignore_broadcast_ssid=1',
      'wpa_passphrase=guest-secret', 'access_network_type=1', 'ctrl_interface=/var/run/hostapd',
    ]));
    expect(settings.some((l) => /^(bss|bssid|interface|driver)=/.test(l))).toBe(false);
  });

  it('adds it as the radio next BSS, read back the same', () => {
    const without = TWO.substring(0, TWO.indexOf('bss=wlp11s1'));
    const out = appendNetwork(without, networkSection(FIVE, 'guests'));
    // Numbered after the radio's own BSSID (02:…:01), never copied from the other radio.
    expect(out).toContain('\nbss=wlp11s1\nbssid=02:00:00:00:00:02\nssid=guests\n');
    const n = parseNetworkConfig(out, 'f').get('guests')!;
    expect(n).toMatchObject({ bridge: 'publicBridge', isolated: true, securityType: 'WPA2-PSK', password: 'guest-secret' });
  });

  it('never copies a radio main network: its section is the radio', () => {
    expect(() => networkSection(FIVE, 'home')).toThrow(/main network/);
  });
});
