// The host readers run against a temporary run/proc/lease tree and a mocked execute_argv:
// nothing reads the live /run or /proc, and process.kill is a spy that signals nobody.
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as exec from '../../../utils/exec';
import { HostPaths, createHostDeps, mergeDevices, parseBridgeAddresses } from '../dhcpHostDeps';

jest.mock('../../../utils/exec');
const mockedExec = exec as jest.Mocked<typeof exec>;
const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });

const IP_ADDR = JSON.stringify([
  { ifname: 'lo', addr_info: [{ family: 'inet', local: '127.0.0.1', prefixlen: 8 }] },
  { ifname: 'localBridge', addr_info: [
    { family: 'inet6', local: 'fe80::1', prefixlen: 64 },
    { family: 'inet', local: '192.168.0.1', prefixlen: 24 },
  ] },
  { ifname: 'docker0', addr_info: [{ family: 'inet', local: '172.17.0.1', prefixlen: 16 }] },
  { ifname: 'internalBridge', addr_info: [] },
  { ifname: 'publicBridge', addr_info: [{ family: 'inet', local: '192.168.2.1', prefixlen: 24 }] },
]);

describe('parseBridgeAddresses', () => {
  it('keeps the LAN bridges that have an IPv4 address', () => {
    expect(parseBridgeAddresses(IP_ADDR)).toEqual([
      { name: 'localBridge', address: '192.168.0.1', prefix: 24 },
      { name: 'publicBridge', address: '192.168.2.1', prefix: 24 },
    ]);
  });
});

describe('mergeDevices (Review Focus 5)', () => {
  it('takes every lease, and a neighbour only when its MAC has no lease', () => {
    const leases = [{ mac: 'aa:bb:cc:00:00:05', ip: '192.168.0.81', hostname: 'roamer' }];
    const neighbours = [
      { mac: 'aa:bb:cc:00:00:05', ip: '192.168.0.80' },
      { mac: 'aa:bb:cc:00:00:06', ip: '192.168.0.90' },
    ];
    expect(mergeDevices('localBridge', leases, neighbours)).toEqual([
      { mac: 'aa:bb:cc:00:00:05', ip: '192.168.0.81', bridge: 'localBridge', fromLease: true, hostname: 'roamer' },
      { mac: 'aa:bb:cc:00:00:06', ip: '192.168.0.90', bridge: 'localBridge', fromLease: false },
    ]);
  });
});

describe('createHostDeps', () => {
  let root: string;
  let paths: HostPaths;
  let kill: jest.SpyInstance;

  // btime 1000 s, 100 ticks per second, dnsmasq started 250 ticks after boot: 1002.5 s.
  const fakeProcess = async (pid: number, bridge: string, argv0 = '/usr/sbin/dnsmasq') => {
    await fs.writeFile(path.join(paths.runDir, `nm-dnsmasq-${bridge}.pid`), `${pid}\n`);
    await fs.mkdir(path.join(paths.procDir, String(pid)));
    const cmdline = [argv0, '--keep-in-foreground', `--pid-file=${path.join(paths.runDir, `nm-dnsmasq-${bridge}.pid`)}`, ''];
    await fs.writeFile(path.join(paths.procDir, String(pid), 'cmdline'), cmdline.join('\0'));
    const fields = ['S', ...Array(18).fill('0'), '250', '0'];
    await fs.writeFile(path.join(paths.procDir, String(pid), 'stat'), `${pid} (dns) masq) ${fields.join(' ')}\n`);
  };

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'dhcp-host-deps-'));
    paths = {
      hostsDir: path.join(root, 'hosts.d'),
      domainConfPath: path.join(root, 'domain.conf'),
      leaseDir: path.join(root, 'leases'),
      runDir: path.join(root, 'run'),
      procDir: path.join(root, 'proc'),
    };
    for (const dir of [paths.leaseDir, paths.runDir, paths.procDir]) await fs.mkdir(dir);
    await fs.writeFile(path.join(paths.procDir, 'stat'), 'cpu  1 2 3\nbtime 1000\nprocesses 5\n');
    mockedExec.execute_argv.mockReset();
    mockedExec.execute_argv.mockImplementation(async (file, args) => {
      if (file === 'ip' && args.join(' ') === '-j addr show') return ok(IP_ADDR);
      if (file === 'getconf') return ok('100\n');
      if (file === 'ip' && args[0] === 'neigh') {
        return ok(args[3] === 'localBridge' ? '192.168.0.80 lladdr AA:BB:CC:00:00:05 STALE\n192.168.0.90 lladdr aa:bb:cc:00:00:06 REACHABLE\n' : '');
      }
      throw new Error(`unexpected command ${file} ${args.join(' ')}`);
    });
    kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
  });
  afterEach(async () => {
    kill.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('reads each bridge, whether its dnsmasq runs, and when it started', async () => {
    await fakeProcess(4242, 'localBridge');
    expect(await createHostDeps(paths).bridges()).toEqual([
      { name: 'localBridge', address: '192.168.0.1', prefix: 24, running: true, startedAt: 1002500 },
      { name: 'publicBridge', address: '192.168.2.1', prefix: 24, running: false },
    ]);
    expect(mockedExec.execute_argv).toHaveBeenCalledWith('ip', ['-j', 'addr', 'show'], { quiet: true });
  });

  it('counts a recycled pid as not running, and never signals it (Review Focus 3)', async () => {
    await fakeProcess(4242, 'localBridge', '/usr/bin/sleep');
    await fakeProcess(4343, 'internalBridge');
    await fs.writeFile(path.join(paths.runDir, 'nm-dnsmasq-publicBridge.pid'), '4343\n');
    const deps = createHostDeps(paths);
    expect((await deps.bridges()).map((b) => b.running)).toEqual([false, false]);
    expect(await deps.hup('localBridge')).toBe(false);
    expect(await deps.hup('publicBridge')).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it('HUPs a running instance, and reports a missing pid file or ESRCH as not running', async () => {
    await fakeProcess(4242, 'localBridge');
    const deps = createHostDeps(paths);
    expect(await deps.hup('localBridge')).toBe(true);
    expect(kill).toHaveBeenCalledWith(4242, 'SIGHUP');
    expect(await deps.hup('internalBridge')).toBe(false);
    kill.mockImplementation(() => { throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }); });
    expect(await deps.hup('localBridge')).toBe(false);
    kill.mockImplementation(() => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }); });
    await expect(deps.hup('localBridge')).rejects.toThrow('EPERM');
  });

  it('lists leases first and neighbours only for MACs without one', async () => {
    await fs.writeFile(path.join(paths.leaseDir, 'dnsmasq-localBridge.leases'), '0 aa:bb:cc:00:00:05 192.168.0.81 roamer *\n');
    expect(await createHostDeps(paths).devices()).toEqual([
      { mac: 'aa:bb:cc:00:00:05', ip: '192.168.0.81', bridge: 'localBridge', fromLease: true, hostname: 'roamer' },
      { mac: 'aa:bb:cc:00:00:06', ip: '192.168.0.90', bridge: 'localBridge', fromLease: false },
    ]);
  });

  it('throws when ip cannot be read, rather than answering with no bridge', async () => {
    mockedExec.execute_argv.mockResolvedValue({ stdout: '', stderr: 'boom', exitCode: 1 });
    await expect(createHostDeps(paths).bridges()).rejects.toThrow('boom');
    await expect(createHostDeps(paths).devices()).rejects.toThrow('boom');
  });

  it("reads domain.conf's mtime, 0 when it is absent", async () => {
    const deps = createHostDeps(paths);
    expect(await deps.domainConfChangedAt()).toBe(0);
    await fs.writeFile(paths.domainConfPath, '');
    await fs.utimes(paths.domainConfPath, 1500, 1500);
    expect(await deps.domainConfChangedAt()).toBe(1500000);
  });
});
