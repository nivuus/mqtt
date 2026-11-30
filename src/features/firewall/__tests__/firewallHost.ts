// A host double for the firewall tests: firewalld's zones and the kernel's
// interfaces and routes, answered to `firewall-cmd` and `ip -j`. Addresses are
// documentation ranges (RFC 5737) for the public side.

import { CommandResult } from '../../../utils/exec';

export const ACTIVE_ZONES = [
  'docker', '  interfaces: docker0',
  'external', '  interfaces: enp1s0 ppp0',
  'home (default)', '  interfaces: localBridge enp2s0',
  'internal', '  interfaces: vmBridge enp3s0',
  'public', '  interfaces: guestBridge',
  'vpn', '  interfaces: tun0',
].join('\n');

export const ALL_ZONES = 'block docker drop external home internal public trusted vpn';

const link = (ifname: string, ipv4: string[] = [], master?: string) => ({
  ifname, ...(master && { master }),
  addr_info: [
    ...ipv4.map((local) => ({ family: 'inet', local, prefixlen: 24 })),
    { family: 'inet6', local: 'fe80::1', prefixlen: 64 },
  ],
});

/** `ppp0` is bound to a zone but does not exist (fallback uplink, link down). */
export const LINKS = [
  link('lo', ['127.0.0.1']),
  link('enp1s0', ['198.51.100.7']),
  link('localBridge', ['192.168.0.1']),
  link('enp2s0', [], 'localBridge'),
  link('guestBridge', ['192.168.2.1']),
  link('vmBridge', ['192.168.3.1']),
  link('enp3s0'),
  link('docker0', ['172.17.0.1']),
  link('tun0', ['10.20.0.2']),
];

export const ROUTES_V4 = [
  { dst: 'default', gateway: '198.51.100.1', dev: 'enp1s0' },
  { dst: 'default', dev: 'tun0', table: '200' },
  { dst: '192.168.0.0/24', dev: 'localBridge' },
  { dst: '224.0.0.0/4', dev: 'localBridge' },
  { type: 'local', dst: '192.168.0.1', dev: 'localBridge', table: 'local' },
];

export const ROUTES_V6 = [
  { dst: 'default', gateway: 'fe80::ba0:bab', dev: 'enp1s0' },
  { type: 'unreachable', dst: 'default', dev: 'lo', table: '200' },
  { dst: '2001:db8:1::/64', dev: 'localBridge' },
];

export interface FirewallHost {
  /** argv of every `firewall-cmd` call that changes something. */
  changes: string[][];
  /** Set to make `ip` fail. */
  ipFails: boolean;
  exec(file: string, args: string[]): Promise<CommandResult>;
}

export function makeFirewallHost(): FirewallHost {
  const ok = (stdout = ''): CommandResult => ({ stdout, stderr: '', exitCode: 0 });
  const host: FirewallHost = {
    changes: [],
    ipFails: false,
    exec: async (file, args) => {
      if (file === 'ip') {
        if (host.ipFails) return { stdout: '', stderr: 'Cannot open netlink socket', exitCode: 1 };
        if (args.includes('addr')) return ok(JSON.stringify(LINKS));
        if (args.includes('route')) return ok(JSON.stringify(args.includes('-6') ? ROUTES_V6 : ROUTES_V4));
      }
      if (file !== 'firewall-cmd') throw new Error(`unexpected command ${file} ${args.join(' ')}`);
      if (args[0] === '--get-active-zones') return ok(ACTIVE_ZONES);
      if (args[0] === '--get-zones') return ok(ALL_ZONES);
      if (args.some((a) => /^--(add|remove|change)-/.test(a))) {
        host.changes.push(args);
        return ok('success');
      }
      if (args[1] === '--query-masquerade') return { stdout: 'no', stderr: '', exitCode: 1 };
      return ok('');
    },
  };
  return host;
}
