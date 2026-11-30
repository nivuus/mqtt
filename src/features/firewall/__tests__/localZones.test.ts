// Which firewalld zones the agent may open rules in: only those it can prove
// face local networks, from the kernel's addresses and routes.

import { parseActiveZones } from '../firewallQueries';
import { exposureView, parseInterfaces, parseUplinkDevices, HostNetwork } from '../localZones';
import { ACTIVE_ZONES, LINKS, ROUTES_V4, ROUTES_V6 } from './firewallHost';

const network = (): HostNetwork => ({
  interfaces: parseInterfaces(JSON.stringify(LINKS)),
  uplinkDevices: new Set([...parseUplinkDevices(JSON.stringify(ROUTES_V4)), ...parseUplinkDevices(JSON.stringify(ROUTES_V6))]),
});
const view = () => exposureView(parseActiveZones(ACTIVE_ZONES), network());

describe('parseUplinkDevices', () => {
  it('keeps the devices of default routes in any table, not of local or unreachable ones', () => {
    expect(parseUplinkDevices(JSON.stringify(ROUTES_V4))).toEqual(['enp1s0', 'tun0']);
    expect(parseUplinkDevices(JSON.stringify(ROUTES_V6))).toEqual(['enp1s0']);
  });

  it('counts a default route split in halves and multipath next hops', () => {
    expect(parseUplinkDevices(JSON.stringify([
      { dst: '0.0.0.0/1', dev: 'tun1' }, { dst: '128.0.0.0/1', dev: 'tun1' },
      { dst: '2000::/3', dev: 'he0' },
      { dst: 'default', nexthops: [{ dev: 'wanA' }, { dev: 'wanB' }] },
      { dst: '10.0.0.0/8', dev: 'corp0' },
    ]))).toEqual(['tun1', 'he0', 'wanA', 'wanB']);
  });
});

describe('zone exposure', () => {
  it.each(['home', 'public', 'docker'])('proves %s local', (zone) => {
    expect(view().zone(zone)).toEqual({ local: true });
  });

  it.each([
    ['external', 'interface-uplink', 'enp1s0'],
    ['vpn', 'interface-uplink', 'tun0'],
    ['internal', 'interface-unaddressed', 'enp3s0'],
    ['trusted', 'zone-inactive', undefined],
  ])('refuses %s (%s)', (zone, reason, iface) => {
    expect(view().zone(zone)).toEqual({ local: false, reason, ...(iface && { interface: iface }) });
  });

  it('refuses a zone bound to an interface that does not exist (a fallback uplink that is down)', () => {
    const zones = new Map([['external', ['ppp0']]]);
    expect(exposureView(zones, network()).zone('external')).toEqual({ local: false, reason: 'interface-unknown', interface: 'ppp0' });
  });

  it('refuses a public address without any default route', () => {
    const net = network();
    net.uplinkDevices.clear();
    expect(exposureView(parseActiveZones(ACTIVE_ZONES), net).zone('external'))
      .toEqual({ local: false, reason: 'interface-public', interface: 'enp1s0' });
  });

  it('refuses carrier-grade NAT space, which belongs to the provider', () => {
    const net = network();
    net.interfaces.set('cgn0', { name: 'cgn0', ipv4: ['100.64.3.9'] });
    expect(exposureView(new Map([['z', ['cgn0']]]), net).zone('z')).toMatchObject({ reason: 'interface-public' });
  });
});

describe('interface exposure', () => {
  it('judges a bridge port by its bridge', () => {
    expect(view().iface('enp2s0')).toEqual({ local: true });
    const net = network();
    net.interfaces.set('wanPort', { name: 'wanPort', master: 'enp1s0', ipv4: [] });
    expect(exposureView(new Map(), net).iface('wanPort')).toEqual({ local: false, reason: 'interface-uplink', interface: 'wanPort' });
  });

  it('refuses the uplink and accepts a local bridge', () => {
    expect(view().iface('enp1s0')).toMatchObject({ local: false, reason: 'interface-uplink' });
    expect(view().iface('guestBridge')).toEqual({ local: true });
  });
});
