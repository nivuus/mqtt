/**
 * The live host behind DhcpReservationStore: the LAN bridges from `ip -j addr show`, each
 * bridge's NetworkManager dnsmasq from `/run/nm-dnsmasq-<bridge>.pid`, the connected devices
 * from the dnsmasq leases and the neighbour table (the readers ConnectedDevices uses), and
 * SIGHUP. Every path is a parameter so tests run against a temporary tree.
 *
 * A pid file outlives its process (NetworkManager does not remove it when the VM's bridge goes
 * down), and the pid may since belong to another process: an instance counts as running only
 * when `/proc/<pid>/cmdline` is dnsmasq started with that very `--pid-file`. Nothing else is
 * ever signalled.
 */
import { promises as fs } from 'fs';
import * as path from 'path';
import { execute_argv } from '../../utils/exec';
import { DEFAULT_DNSMASQ_LEASE_DIR, DnsmasqLease, readBridgeLeases } from './dnsmasqLeases';
import { StoreBridge, StoreDeps, StoreDevice } from './dhcpReservations';
import { LAN_BRIDGES } from './lanBridges';
import { Neighbour, parseNeighbours } from './neighbours';

export interface HostPaths {
  hostsDir: string;
  domainConfPath: string;
  leaseDir: string;
  runDir: string;
  procDir: string;
}

export const HOST_PATHS: HostPaths = {
  hostsDir: '/etc/dnsmasq-dhcp-hosts.d',
  domainConfPath: '/etc/NetworkManager/dnsmasq-shared.d/domain.conf',
  leaseDir: DEFAULT_DNSMASQ_LEASE_DIR,
  runDir: '/run',
  procDir: '/proc',
};

type BridgeAddress = Pick<StoreBridge, 'name' | 'address' | 'prefix'>;

/** The LAN bridges of `ip -j addr show` that carry an IPv4 address, with the first one. */
export function parseBridgeAddresses(json: string): BridgeAddress[] {
  const found: BridgeAddress[] = [];
  for (const link of JSON.parse(json) as any[]) {
    if (!LAN_BRIDGES.has(link?.ifname)) continue;
    const inet = (Array.isArray(link.addr_info) ? link.addr_info : [])
      .find((a: any) => a?.family === 'inet' && typeof a.local === 'string' && Number.isInteger(a.prefixlen));
    if (inet) found.push({ name: link.ifname, address: inet.local, prefix: inet.prefixlen });
  }
  return found;
}

/** Every lease of `bridge`, then the neighbours whose MAC has none: a lease says where a device will be. */
export function mergeDevices(bridge: string, leases: Pick<DnsmasqLease, 'mac' | 'ip' | 'hostname'>[], neighbours: Neighbour[]): StoreDevice[] {
  const devices: StoreDevice[] = leases.map(({ mac, ip, hostname }) =>
    ({ mac, ip, bridge, fromLease: true, ...(hostname !== undefined && { hostname }) }));
  const leased = new Set(leases.map((l) => l.mac));
  for (const { mac, ip } of neighbours) {
    if (!leased.has(mac)) devices.push({ mac, ip, bridge, fromLease: false });
  }
  return devices;
}

async function read(file: string, args: string[]): Promise<string> {
  const result = await execute_argv(file, args, { quiet: true });
  if (result.exitCode !== 0) {
    throw new Error(`${file} ${args.join(' ')} failed: ${result.stderr.trim() || result.spawnError || `exit ${result.exitCode}`}`);
  }
  return result.stdout;
}

/** The file's content, or null when it does not exist (a pid file removed, a process gone). */
async function readIfPresent(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export function createHostDeps(paths: HostPaths = HOST_PATHS): StoreDeps {
  let ticksPerSecond: Promise<number> | undefined;
  const clockTicks = (): Promise<number> => {
    ticksPerSecond ??= read('getconf', ['CLK_TCK']).then((out) => {
      const value = Number(out.trim());
      if (!Number.isInteger(value) || value <= 0) throw new Error(`getconf CLK_TCK gave ${out.trim()}`);
      return value;
    });
    return ticksPerSecond;
  };

  /** The pid of `bridge`'s dnsmasq, or null when it is not running. */
  const instancePid = async (bridge: string): Promise<number | null> => {
    const pidFile = path.join(paths.runDir, `nm-dnsmasq-${bridge}.pid`);
    const pid = Number((await readIfPresent(pidFile))?.trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    const cmdline = await readIfPresent(path.join(paths.procDir, String(pid), 'cmdline'));
    if (cmdline === null) return null;
    const argv = cmdline.split('\0');
    return path.basename(argv[0]) === 'dnsmasq' && argv.includes(`--pid-file=${pidFile}`) ? pid : null;
  };

  /** ms since the epoch: field 22 of /proc/<pid>/stat (ticks after boot) plus the boot time. */
  const startedAt = async (pid: number): Promise<number | undefined> => {
    const stat = await readIfPresent(path.join(paths.procDir, String(pid), 'stat'));
    if (stat === null) return undefined;
    // The command name (field 2) may hold spaces and parentheses: count from the last ')'.
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/)[19]);
    const btime = Number(/^btime (\d+)$/m.exec(await fs.readFile(path.join(paths.procDir, 'stat'), 'utf8'))?.[1]);
    if (!Number.isFinite(ticks) || !Number.isFinite(btime)) throw new Error(`unreadable start time of pid ${pid}`);
    return Math.round((btime + ticks / (await clockTicks())) * 1000);
  };

  const bridgeAddresses = async () => parseBridgeAddresses(await read('ip', ['-j', 'addr', 'show']));

  return {
    hostsDir: paths.hostsDir,
    domainConfPath: paths.domainConfPath,

    async bridges() {
      const bridges: StoreBridge[] = [];
      for (const bridge of await bridgeAddresses()) {
        const pid = await instancePid(bridge.name);
        const started = pid === null ? undefined : await startedAt(pid);
        // A process that ended between the two reads is not running.
        bridges.push({ ...bridge, running: started !== undefined, ...(started !== undefined && { startedAt: started }) });
      }
      return bridges;
    },

    async devices() {
      const devices: StoreDevice[] = [];
      for (const { name } of await bridgeAddresses()) {
        const leases = await readBridgeLeases(paths.leaseDir, name);
        const neighbours = parseNeighbours(await read('ip', ['neigh', 'show', 'dev', name]));
        devices.push(...mergeDevices(name, leases, neighbours));
      }
      return devices;
    },

    async domainConfChangedAt() {
      try {
        return (await fs.stat(paths.domainConfPath)).mtimeMs;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
        throw err;
      }
    },

    async hup(bridge) {
      const pid = await instancePid(bridge);
      if (pid === null) return false;
      try {
        process.kill(pid, 'SIGHUP');
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
        throw err;
      }
    },
  };
}
