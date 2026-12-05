// src/features/wifi/__tests__/guestJoin.test.ts

import { guestJoinInfo } from '../guestJoin';
import { NetworkConfig } from '../hostapdConfigText';
import { SecurityType } from '../securityProfiles';

const net = (over: Partial<NetworkConfig> = {}): NetworkConfig => ({
  ssid: 'guests', password: 'g', securityType: 'WPA2-PSK', configFiles: ['/etc/hostapd/2.4Ghz.conf'],
  isPrimary: false, bridge: 'publicBridge', hidden: false, isolated: true, ...over,
});

describe('guestJoinInfo', () => {
  it('one guest SSID on both radios is one network', () => {
    const networks = [net(), net({ configFiles: ['/etc/hostapd/5Ghz.conf'] })];
    expect(guestJoinInfo(networks, 'publicBridge')).toEqual({
      ok: true, join: { ssid: 'guests', password: 'g', security: 'WPA', hidden: false },
    });
  });

  it.each<SecurityType>(['WPA2-PSK', 'WPA3-SAE', 'WPA2/WPA3-Mixed'])('%s maps to WPA', (securityType) => {
    expect(guestJoinInfo([net({ securityType })], 'publicBridge')).toMatchObject({ ok: true, join: { security: 'WPA' } });
  });

  it('Open maps to nopass with an empty password', () => {
    const result = guestJoinInfo([net({ securityType: 'Open', password: 'left-over' })], 'publicBridge');
    expect(result).toEqual({ ok: true, join: { ssid: 'guests', password: '', security: 'nopass', hidden: false } });
  });

  it('a hidden network is reported as hidden', () => {
    expect(guestJoinInfo([net({ hidden: true })], 'publicBridge')).toMatchObject({ ok: true, join: { hidden: true } });
  });

  it('no BSS on the guest bridge', () => {
    expect(guestJoinInfo([net({ bridge: 'localBridge' })], 'publicBridge')).toEqual({ ok: false, reason: 'none' });
    expect(guestJoinInfo([], 'publicBridge')).toEqual({ ok: false, reason: 'none' });
  });

  it('two different SSIDs on the guest bridge', () => {
    expect(guestJoinInfo([net(), net({ ssid: 'party' })], 'publicBridge')).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('the same SSID with different passphrases on the guest bridge is ambiguous', () => {
    expect(guestJoinInfo([net(), net({ password: 'other' })], 'publicBridge')).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('the guest SSID also served on another bridge is ambiguous, never the other passphrase', () => {
    const home = net({ ssid: 'guests', password: 'home-secret', bridge: 'localBridge', isPrimary: true });
    for (const list of [[home, net()], [net(), home]]) {
      const result = guestJoinInfo(list, 'publicBridge');
      expect(result).toEqual({ ok: false, reason: 'ambiguous' });
      expect(JSON.stringify(result)).not.toContain('home-secret');
    }
  });

  it('a network on another bridge is never returned', () => {
    const home = net({ ssid: 'home', password: 'home-secret', bridge: 'localBridge', isPrimary: true });
    expect(guestJoinInfo([home, net()], 'publicBridge')).toMatchObject({ ok: true, join: { ssid: 'guests' } });
    expect(JSON.stringify(guestJoinInfo([home, net()], 'publicBridge'))).not.toContain('home-secret');
  });
});
