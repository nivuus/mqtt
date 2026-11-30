// src/features/firewall/localZones.ts
//
// Which firewalld zones face only local networks, read from the kernel at the
// moment a command arrives. Opening a rule in a zone, or moving an interface,
// is refused unless every interface involved is proven local: a zone that
// holds an uplink is the host's Internet-facing side, and one MQTT message
// must not be able to open it.
//
// Nothing here names a zone or an interface. An interface is local when it
// exists, carries no default route (in any routing table, IPv4 or IPv6) and
// every IPv4 address it has is private, loopback or link-local; a bridge port
// is judged by its bridge. Everything else is refused, including what cannot
// be told: an interface without IPv4 address (the parent of a PPPoE link that
// is down, an unplugged port) or one firewalld knows but the kernel does not.
// Limit: an IPv6-only local interface cannot be proven local and is refused.

import { BlockList } from 'net';
import { execute_argv } from '../../utils/exec';
import { parseActiveZones } from './firewallQueries';

export type ExposureReason =
  | 'zone-inactive'          // the zone has no interface
  | 'interface-unknown'      // bound to the zone, absent from the kernel
  | 'interface-uplink'       // carries a default route
  | 'interface-public'       // has an address outside the local ranges
  | 'interface-unaddressed'  // has no IPv4 address
  | 'network-unreadable';    // interfaces, routes or zones could not be read

export type Exposure = { local: true } | { local: false; reason: ExposureReason; interface?: string };

export interface HostInterface {
  name: string;
  /** The bridge (or bond) this interface is a port of. */
  master?: string;
  ipv4: string[];
}

export interface HostNetwork {
  interfaces: Map<string, HostInterface>;
  /** Devices that carry a default route. */
  uplinkDevices: Set<string>;
}

export interface ExposureView {
  zone(zone: string): Exposure;
  iface(name: string): Exposure;
}

// RFC 1918, loopback and RFC 3927 link-local. Shared address space (100.64/10) is the
// provider's network, not the home's, and stays out.
const LOCAL_IPV4 = new BlockList();
LOCAL_IPV4.addSubnet('10.0.0.0', 8, 'ipv4');
LOCAL_IPV4.addSubnet('172.16.0.0', 12, 'ipv4');
LOCAL_IPV4.addSubnet('192.168.0.0', 16, 'ipv4');
LOCAL_IPV4.addSubnet('127.0.0.0', 8, 'ipv4');
LOCAL_IPV4.addSubnet('169.254.0.0', 16, 'ipv4');

/**
 * A default route is sometimes installed as two or more wide routes that win over the
 * real one (OpenVPN's 0.0.0.0/1 + 128.0.0.0/1, IPv6's 2000::/3): a route covering an
 * eighth of the address space or more counts as one.
 */
const DEFAULT_LIKE_BELOW_PREFIX = 4;

/** Route types that deliver nothing to a device. */
const NON_FORWARDING_ROUTE_TYPES = new Set(['local', 'broadcast', 'multicast', 'anycast', 'unreachable', 'blackhole', 'prohibit', 'throw']);

/** Parses `ip -j addr show`. */
export function parseInterfaces(json: string): Map<string, HostInterface> {
  const interfaces = new Map<string, HostInterface>();
  for (const link of JSON.parse(json) as any[]) {
    if (typeof link?.ifname !== 'string') continue;
    const ipv4 = (Array.isArray(link.addr_info) ? link.addr_info : [])
      .filter((a: any) => a?.family === 'inet' && typeof a.local === 'string')
      .map((a: any) => a.local as string);
    interfaces.set(link.ifname, { name: link.ifname, ...(typeof link.master === 'string' && { master: link.master }), ipv4 });
  }
  return interfaces;
}

/** Parses `ip -j route show table all` (either family): the devices of default routes, in order. */
export function parseUplinkDevices(json: string): string[] {
  const devices: string[] = [];
  for (const route of JSON.parse(json) as any[]) {
    if (NON_FORWARDING_ROUTE_TYPES.has(route?.type)) continue;
    const dst = String(route?.dst ?? '');
    const prefix = dst === 'default' ? 0 : Number(dst.split('/')[1] ?? NaN);
    if (!(prefix < DEFAULT_LIKE_BELOW_PREFIX)) continue;
    const hops = Array.isArray(route.nexthops) ? route.nexthops.map((hop: any) => hop?.dev) : [];
    for (const dev of [route.dev, ...hops]) {
      if (typeof dev === 'string' && !devices.includes(dev)) devices.push(dev);
    }
  }
  return devices;
}

function interfaceExposure(name: string, network: HostNetwork, seen: Set<string> = new Set()): Exposure {
  const refused = (reason: ExposureReason): Exposure => ({ local: false, reason, interface: name });
  const iface = network.interfaces.get(name);
  if (!iface || seen.has(name)) return refused('interface-unknown');
  if (network.uplinkDevices.has(name)) return refused('interface-uplink');
  if (iface.master) {
    const master = interfaceExposure(iface.master, network, new Set(seen).add(name));
    return master.local ? master : refused(master.reason);
  }
  if (iface.ipv4.length === 0) return refused('interface-unaddressed');
  if (!iface.ipv4.every((address) => LOCAL_IPV4.check(address, 'ipv4'))) return refused('interface-public');
  return { local: true };
}

/** The exposure of every zone and interface, for firewalld's active zones on this network. */
export function exposureView(activeZones: Map<string, string[]>, network: HostNetwork): ExposureView {
  return {
    iface: (name) => interfaceExposure(name, network),
    zone: (zone) => {
      const interfaces = activeZones.get(zone) ?? [];
      if (interfaces.length === 0) return { local: false, reason: 'zone-inactive' };
      for (const name of interfaces) {
        const exposure = interfaceExposure(name, network);
        if (!exposure.local) return exposure;
      }
      return { local: true };
    },
  };
}

async function read(file: string, args: string[]): Promise<string> {
  const result = await execute_argv(file, args, { quiet: true });
  if (result.exitCode !== 0) {
    throw new Error(`${file} ${args.join(' ')} failed: ${result.stderr.trim() || result.spawnError || `exit ${result.exitCode}`}`);
  }
  return result.stdout;
}

/** Reads firewalld's active zones and the kernel's interfaces and routes; throws when any cannot be read. */
export async function readExposure(): Promise<ExposureView> {
  const activeZones = parseActiveZones(await read('firewall-cmd', ['--get-active-zones']));
  const interfaces = parseInterfaces(await read('ip', ['-j', 'addr', 'show']));
  const uplinkDevices = new Set([
    ...parseUplinkDevices(await read('ip', ['-j', '-4', 'route', 'show', 'table', 'all'])),
    ...parseUplinkDevices(await read('ip', ['-j', '-6', 'route', 'show', 'table', 'all'])),
  ]);
  return exposureView(activeZones, { interfaces, uplinkDevices });
}
