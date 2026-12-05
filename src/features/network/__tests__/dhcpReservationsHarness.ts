// A temporary hosts directory and fake host readers for the reservation store's tests:
// nothing here reads the live host or signals a process.
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DhcpReservationStore, StoreBridge, StoreDevice, StoreDeps } from '../dhcpReservations';

export const PRINTER = '02:00:00:00:00:0a';
export const LAPTOP = 'aa:bb:cc:00:00:02';
export const GUEST = 'aa:bb:cc:00:00:03';
export const VM = 'aa:bb:cc:00:00:04';
export const ROAMER = 'aa:bb:cc:00:00:05';

export interface Fixture {
  dir: string;
  hostsDir: string;
  domainConfPath: string;
  bridges: StoreBridge[];
  devices: StoreDevice[];
  domainConfChangedAt: number;
  hupped: string[];
  deps: StoreDeps;
  store: DhcpReservationStore;
}

/** localBridge and publicBridge running since t=1000, internalBridge stopped; domain.conf older than both. */
export async function makeFixture(): Promise<Fixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dhcp-reservations-'));
  const hostsDir = path.join(dir, 'hosts.d');
  await fs.mkdir(hostsDir);
  const fixture = {
    dir,
    hostsDir,
    domainConfPath: path.join(dir, 'domain.conf'),
    bridges: [
      { name: 'localBridge', address: '192.168.0.1', prefix: 24, running: true, startedAt: 1000 },
      { name: 'internalBridge', address: '192.168.3.1', prefix: 24, running: false },
      { name: 'publicBridge', address: '192.168.2.1', prefix: 24, running: true, startedAt: 1000 },
    ],
    devices: [
      { mac: PRINTER, ip: '192.168.0.68', bridge: 'localBridge', fromLease: true },
      { mac: LAPTOP, ip: '192.168.0.50', bridge: 'localBridge', fromLease: true },
      { mac: GUEST, ip: '192.168.2.30', bridge: 'publicBridge', fromLease: true },
      { mac: VM, ip: '192.168.3.20', bridge: 'internalBridge', fromLease: true },
    ],
    domainConfChangedAt: 500,
    hupped: [] as string[],
  } as Fixture;
  fixture.deps = {
    hostsDir,
    domainConfPath: fixture.domainConfPath,
    bridges: async () => fixture.bridges.map((b) => ({ ...b })),
    devices: async () => fixture.devices.map((d) => ({ ...d })),
    domainConfChangedAt: async () => fixture.domainConfChangedAt,
    hup: async (bridge) => {
      fixture.hupped.push(bridge);
      return fixture.bridges.some((b) => b.name === bridge && b.running);
    },
  };
  fixture.store = new DhcpReservationStore(fixture.deps);
  return fixture;
}

export async function removeFixture(fixture: Fixture): Promise<void> {
  await fs.rm(fixture.dir, { recursive: true, force: true });
}

export const listHosts = async (fixture: Fixture): Promise<string[]> => (await fs.readdir(fixture.hostsDir)).sort();

export const readHost = (fixture: Fixture, name: string): Promise<string> =>
  fs.readFile(path.join(fixture.hostsDir, name), 'utf8');

export const writeHost = (fixture: Fixture, name: string, content: string): Promise<void> =>
  fs.writeFile(path.join(fixture.hostsDir, name), content);

export const writeDomainConf = (fixture: Fixture, content: string): Promise<void> =>
  fs.writeFile(fixture.domainConfPath, content);
