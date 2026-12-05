/**
 * The DHCP reservations of the LAN, one file per reservation in the directory dnsmasq reads
 * through `dhcp-hostsdir` (format in dhcpHostsFile.ts). The store owns that directory, reads
 * `domain.conf` and never writes it.
 *
 * Names dnsmasq skips in a hosts directory (dnsmasq 2.91: src/inotify.c:211-215 on the first
 * scan, src/inotify.c:273-276 on inotify events, src/option.c:5664-5666 in `file_filter`): the
 * empty name, a name ending with `~`, a name both starting and ending with `#`, and a name
 * starting with `.`. The atomic writer's temp file starts with `.`, so dnsmasq never reads it
 * half-written; the rename that follows is an IN_MOVED_TO event, which the hosts directory
 * watch includes (src/inotify.c:192).
 *
 * dnsmasq reads a new or changed file at once but keeps the record of a replaced or removed one
 * until SIGHUP (man/dnsmasq.8:1301-1308; SIGHUP runs `reread_dhcp`, src/option.c:5846): a change
 * or a release is followed by a SIGHUP of every instance. A new file needs none.
 *
 * A file in the directory is ours when it parses and bears its MAC's name (`ownedReservation`);
 * any other is foreign: listed, never written or removed, and the MACs and addresses it names
 * (read best effort) block a reservation, since dnsmasq applies them too.
 *
 * Checks of a reservation, in this order (the first that fails is the answer):
 *  1. `mac`, `ip`, `label` well-formed (`invalid`, detail = field);
 *  2. the MAC has a legacy `dhcp-host=` line in domain.conf (`legacy`);
 *  3. its file name is held by a file that is not ours (`write`, detail = file name);
 *  4. a foreign file names the MAC (`address-taken`, detail = file name);
 *  5. a new MAC must be a connected device (`not-connected`);
 *  6. the device's bridge — or, when it is not connected, its reserved address's — or the
 *     requested address's is the guest network (`guest-network`);
 *  7. the device is not connected and its reserved address is on no bridge that is up, while a
 *     LAN bridge is down (`bridge-down`, detail = the bridges down): with no address on that
 *     bridge its network is unknown, so the reservation cannot be changed now (only released);
 *  8. the address lies on another network than that bridge (`wrong-network`);
 *  9. it is the bridge's own, network or broadcast address (`reserved-address`);
 * 10. another MAC has it in a file or a legacy line (`address-taken`), or a foreign file gives it
 *     (`address-taken`, detail = file name);
 * 11. another MAC holds a lease on it (`address-leased`);
 * 12. the old or the new address is on a stale bridge (`pending-restart`).
 */
import { promises as fs } from 'fs';
import * as path from 'path';
import { ActionResult, failure } from '../../core/actionResult';
import { writeFileAtomic } from '../vpn/atomicFile';
import {
  Reservation, checkLabel, fileNameFor, formatReservation, hostEntriesOf, hostsDirConfigured, normaliseMac,
  ownedReservation, parseLegacyLines,
} from './dhcpHostsFile';
import { GUEST_BRIDGE, LAN_BRIDGES } from './lanBridges';

export interface StoreBridge {
  name: string;
  address: string;
  prefix: number;
  /** Whether that bridge's dnsmasq is running. */
  running: boolean;
  /** When that dnsmasq started, ms since the epoch; unknown counts as stale. */
  startedAt?: number;
}

export interface StoreDevice {
  mac: string;
  ip: string;
  bridge: string;
  fromLease: boolean;
  hostname?: string;
  vendor?: string;
}

export interface StoreDeps {
  hostsDir: string;
  domainConfPath: string;
  bridges(): Promise<StoreBridge[]>;
  /** A MAC may appear twice: once from its lease and once from the neighbour table. */
  devices(): Promise<StoreDevice[]>;
  /** mtime of domain.conf, ms; 0 when it does not exist. */
  domainConfChangedAt(): Promise<number>;
  /** Sends SIGHUP to that bridge's dnsmasq; false when it is not running. */
  hup(bridge: string): Promise<boolean>;
}

/** `bridge` is null when no bridge's subnet holds the address (that bridge is down, or the line is wrong). */
export interface StoreSnapshot {
  reservations: (Reservation & { bridge: string | null })[];
  legacy: { mac: string; ip: string; bridge: string | null }[];
  stale_bridges: string[];
  hostsdir_configured: boolean;
  foreign: string[];
}

/** A file of the hosts directory that is not ours, with what it names (best effort). */
export interface ForeignFile {
  name: string;
  macs: string[];
  ips: string[];
}

interface HostState {
  owned: Map<string, Reservation>;
  foreign: ForeignFile[];
  legacy: { mac: string; ip: string }[];
  domainConf: string;
  bridges: StoreBridge[];
  stale: Set<string>;
}

/** Names dnsmasq does not read in a hosts directory (see the header). */
export function ignoredByDnsmasq(name: string): boolean {
  return name === '' || name.endsWith('~') || name.startsWith('.') || (name.startsWith('#') && name.endsWith('#'));
}

/**
 * A dotted quad dnsmasq reads as written: four octets 0-255 without leading zeros.
 * `Validators.isIPv4` accepts `192.168.0.070`, which no string comparison would match to `.70`.
 */
export function isCanonicalIPv4(ip: string): boolean {
  const octets = ip.split('.');
  return octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o) && String(Number(o)) === o && Number(o) <= 255);
}

/** Addresses are compared as numbers: lease, neighbour, legacy and file entries may spell one differently. */
export const ipToInt = (ip: string): number => ip.split('.').reduce((n, octet) => n * 256 + Number(octet), 0);
const maskOf = (prefix: number): number => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);
const networkOf = (ip: string, prefix: number): number => (ipToInt(ip) & maskOf(prefix)) >>> 0;

function bridgeOf(ip: string, bridges: StoreBridge[]): StoreBridge | null {
  return bridges.find((b) => networkOf(ip, b.prefix) === networkOf(b.address, b.prefix)) ?? null;
}

function isReservedAddress(ip: string, bridge: StoreBridge): boolean {
  const value = ipToInt(ip);
  const network = networkOf(bridge.address, bridge.prefix);
  const broadcast = (network | ~maskOf(bridge.prefix)) >>> 0;
  return value === ipToInt(bridge.address) || value === network || value === broadcast;
}

/** A bridge whose running dnsmasq may still apply `domain.conf` lines removed since it started. */
function isStale(bridge: StoreBridge, changedAt: number): boolean {
  return bridge.running && (bridge.startedAt === undefined || bridge.startedAt < changedAt);
}

async function readOptional(file: string): Promise<string> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class DhcpReservationStore {
  /** Tail of the chain that runs changes one at a time; it never rejects. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: StoreDeps) {}

  /** Runs in turn with the changes: a release between listing and reading a file would make it vanish. */
  snapshot(): Promise<StoreSnapshot> {
    return this.serialised(() => this.snapshotNow());
  }

  private async snapshotNow(): Promise<StoreSnapshot> {
    const state = await this.readState();
    const bridgeName = (ip: string) => bridgeOf(ip, state.bridges)?.name ?? null;
    return {
      reservations: [...state.owned.values()]
        .sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip))
        .map((r) => ({ ...r, bridge: bridgeName(r.ip) })),
      legacy: state.legacy.map(({ mac, ip }) => ({ mac, ip, bridge: bridgeName(ip) })),
      stale_bridges: state.bridges.filter((b) => state.stale.has(b.name)).map((b) => b.name),
      hostsdir_configured: hostsDirConfigured(state.domainConf, this.deps.hostsDir),
      foreign: state.foreign.map((f) => f.name),
    };
  }

  /** Creates or replaces the reservation of `mac`. An omitted label is an empty one. */
  reserve(params: Record<string, unknown>): Promise<ActionResult> {
    const mac = typeof params.mac === 'string' ? normaliseMac(params.mac) : null;
    if (mac === null) return Promise.resolve(failure('invalid', 'mac'));
    const { ip } = params;
    if (typeof ip !== 'string' || !isCanonicalIPv4(ip)) return Promise.resolve(failure('invalid', 'ip'));
    const label = params.label ?? '';
    if (typeof label !== 'string' || checkLabel(label) !== 'ok') return Promise.resolve(failure('invalid', 'label'));
    return this.serialised(() => this.reserveChecked({ mac, ip, label }));
  }

  release(params: Record<string, unknown>): Promise<ActionResult> {
    const mac = typeof params.mac === 'string' ? normaliseMac(params.mac) : null;
    if (mac === null) return Promise.resolve(failure('invalid', 'mac'));
    return this.serialised(() => this.releaseChecked(mac));
  }

  private serialised<T>(change: () => Promise<T>): Promise<T> {
    const run = this.queue.then(change);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async reserveChecked(wanted: Reservation): Promise<ActionResult> {
    const { mac, ip } = wanted;
    const state = await this.readState();
    if (state.legacy.some((l) => l.mac === mac)) return failure('legacy');
    const fileName = fileNameFor(mac);
    if (state.foreign.some((f) => f.name === fileName)) return failure('write', fileName);
    const namedBy = state.foreign.find((f) => f.macs.includes(mac));
    if (namedBy) return failure('address-taken', namedBy.name);

    const existing = state.owned.get(mac);
    const devices = await this.deps.devices();
    const device = devices.find((d) => d.mac === mac && d.fromLease) ?? devices.find((d) => d.mac === mac);
    if (!existing && !device) return failure('not-connected');

    const home = device ? state.bridges.find((b) => b.name === device.bridge) ?? null : bridgeOf(existing!.ip, state.bridges);
    const target = bridgeOf(ip, state.bridges);
    if (device?.bridge === GUEST_BRIDGE || home?.name === GUEST_BRIDGE || target?.name === GUEST_BRIDGE) {
      return failure('guest-network');
    }
    if (!home && !device) {
      const down = [...LAN_BRIDGES].filter((name) => !state.bridges.some((b) => b.name === name));
      if (down.length > 0) return failure('bridge-down', down.join(', '));
    }
    if (!home || !target || home.name !== target.name) return failure('wrong-network');
    if (isReservedAddress(ip, target)) return failure('reserved-address');
    const wantedIp = ipToInt(ip);
    const takenByFile = [...state.owned.values()].some((r) => r.mac !== mac && ipToInt(r.ip) === wantedIp);
    if (takenByFile || state.legacy.some((l) => ipToInt(l.ip) === wantedIp)) return failure('address-taken');
    const givenBy = state.foreign.find((f) => f.ips.some((other) => ipToInt(other) === wantedIp));
    if (givenBy) return failure('address-taken', givenBy.name);
    if (devices.some((d) => d.fromLease && d.mac !== mac && ipToInt(d.ip) === wantedIp)) return failure('address-leased');
    const oldBridge = existing ? bridgeOf(existing.ip, state.bridges) : null;
    if (state.stale.has(target.name) || (oldBridge && state.stale.has(oldBridge.name))) return failure('pending-restart');

    try {
      await writeFileAtomic(path.join(this.deps.hostsDir, fileName), formatReservation(wanted), 0o644);
    } catch (err) {
      return failure('write', errorText(err));
    }
    const signals = existing ? await this.hupAll(state.bridges) : { signalled: [], not_running: [] };
    return { ok: true, ...wanted, moves_at_renewal: device !== undefined && ipToInt(device.ip) !== wantedIp, ...signals };
  }

  private async releaseChecked(mac: string): Promise<ActionResult> {
    const state = await this.readState();
    if (state.legacy.some((l) => l.mac === mac)) return failure('legacy');
    const existing = state.owned.get(mac);
    if (!existing) return failure('unknown-reservation');
    const bridge = bridgeOf(existing.ip, state.bridges);
    if (bridge && state.stale.has(bridge.name)) return failure('pending-restart');
    try {
      await fs.rm(path.join(this.deps.hostsDir, fileNameFor(mac)));
    } catch (err) {
      return failure('write', errorText(err));
    }
    return { ok: true, ...existing, moves_at_renewal: false, ...(await this.hupAll(state.bridges)) };
  }

  private async hupAll(bridges: StoreBridge[]): Promise<{ signalled: string[]; not_running: string[] }> {
    const signalled: string[] = [];
    const notRunning: string[] = [];
    for (const bridge of bridges) {
      (await this.deps.hup(bridge.name) ? signalled : notRunning).push(bridge.name);
    }
    return { signalled, not_running: notRunning };
  }

  private async readState(): Promise<HostState> {
    const owned = new Map<string, Reservation>();
    const foreign: ForeignFile[] = [];
    for (const entry of await fs.readdir(this.deps.hostsDir, { withFileTypes: true })) {
      if (ignoredByDnsmasq(entry.name)) continue;
      const text = entry.isFile() ? await fs.readFile(path.join(this.deps.hostsDir, entry.name), 'utf8') : '';
      const reservation = ownedReservation(entry.name, text);
      if (reservation) owned.set(reservation.mac, reservation);
      else foreign.push({ name: entry.name, ...hostEntriesOf(text) });
    }
    const domainConf = await readOptional(this.deps.domainConfPath);
    const bridges = await this.deps.bridges();
    const changedAt = await this.deps.domainConfChangedAt();
    return {
      owned,
      foreign: foreign.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      legacy: parseLegacyLines(domainConf).map(({ mac, ip }) => ({ mac, ip })),
      domainConf,
      bridges,
      stale: new Set(bridges.filter((b) => isStale(b, changedAt)).map((b) => b.name)),
    };
  }
}
