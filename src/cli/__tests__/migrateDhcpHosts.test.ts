import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { planMigration, main } from '../migrateDhcpHosts';
import { parseReservation } from '../../features/network/dhcpHostsFile';
import * as execModule from '../../utils/exec';

jest.mock('../../utils/exec');
const mockedExec = execModule as jest.Mocked<typeof execModule>;
const ok = { stdout: '', stderr: '', exitCode: 0 };

const HEADER = '# DHCP reservations: managed from Home Assistant (Serveur → Network), files in /etc/dnsmasq-dhcp-hosts.d';
const domainFor = (hostsDir: string): string => [
  'domain=lan',
  `dhcp-hostsdir=${hostsDir}`,
  '# Imprimante',
  'dhcp-host=AA:BB:CC:00:00:01,192.168.2.10',
  'dhcp-option=3,192.168.2.1',
  '# scanner',
  'dhcp-host=02:00:00:00:00:0a,192.168.2.11',
  '# switch',
  'dhcp-host=aa:bb:cc:00:00:03,192.168.3.2',
  '',
].join('\n');
const DOMAIN = domainFor('/etc/dnsmasq-dhcp-hosts.d');

describe('planMigration', () => {
  it('turns each line into a file, the comment (or the operator\'s label) into the label, and rewrites domain.conf', () => {
    const plan = planMigration(DOMAIN, [], { '02:00:00:00:00:0a': 'Scanner du bureau' });
    expect(plan.conflicts).toEqual([]);
    expect(plan.files).toEqual([
      { name: 'aa-bb-cc-00-00-01.conf', content: '# Imprimante\naa:bb:cc:00:00:01,192.168.2.10\n' },
      { name: '02-00-00-00-00-0a.conf', content: '# Scanner du bureau\n02:00:00:00:00:0a,192.168.2.11\n' },
      { name: 'aa-bb-cc-00-00-03.conf', content: '# switch\naa:bb:cc:00:00:03,192.168.3.2\n' },
    ]);
    expect(plan.newDomainConf).toBe(
      ['domain=lan', 'dhcp-hostsdir=/etc/dnsmasq-dhcp-hosts.d', HEADER, 'dhcp-option=3,192.168.2.1', ''].join('\n'),
    );
    expect(plan.newDomainConf).not.toContain('dhcp-host=');
    expect(plan.removed).toEqual([
      { line: 3, text: '# Imprimante' }, { line: 4, text: 'dhcp-host=AA:BB:CC:00:00:01,192.168.2.10' },
      { line: 6, text: '# scanner' }, { line: 7, text: 'dhcp-host=02:00:00:00:00:0a,192.168.2.11' },
      { line: 8, text: '# switch' }, { line: 9, text: 'dhcp-host=aa:bb:cc:00:00:03,192.168.3.2' },
    ]);
  });

  it('gives an over-long comment an empty label and lists it, never cutting it', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'; // five code points, one grapheme
    const comment = 'a'.repeat(62) + family + 'b';
    const plan = planMigration(`# ${comment}\ndhcp-host=aa:bb:cc:00:00:01,192.168.2.10\n`, []);
    expect(plan.files[0].content).toBe('aa:bb:cc:00:00:01,192.168.2.10\n');
    expect(plan.shortened).toEqual([{ mac: 'aa:bb:cc:00:00:01', original: comment }]);
    const fits = planMigration(`# ${'a'.repeat(59)}${family}\ndhcp-host=aa:bb:cc:00:00:01,192.168.2.10\n`, []);
    expect(parseReservation(fits.files[0].content)!.label).toBe('a'.repeat(59) + family);
    expect(fits.shortened).toEqual([]);
  });

  it('conflicts on a foreign file that names a legacy MAC or gives a legacy address', () => {
    const conf = 'dhcp-host=aa:bb:cc:00:00:01,192.168.2.10\ndhcp-host=aa:bb:cc:00:00:03,192.168.2.11\n';
    const plan = planMigration(conf, [], {}, [
      { name: 'hand.conf', macs: ['aa:bb:cc:00:00:01'], ips: [] },
      { name: 'other.conf', macs: [], ips: ['192.168.2.011'] },
    ]);
    expect(plan.conflicts).toEqual([
      'line 1 (aa:bb:cc:00:00:01,192.168.2.10): hand.conf, which is not a reservation file, also names this MAC',
      'line 2 (aa:bb:cc:00:00:03,192.168.2.11): other.conf, which is not a reservation file, also gives this address',
    ]);
    expect(plan.files).toEqual([]);
    expect(plan.newDomainConf).toBe(conf);
  });

  it('gives a comment of 70 emoji an empty label, whatever the script', () => {
    const comment = '🐈'.repeat(70);
    const plan = planMigration(`# ${comment}\ndhcp-host=aa:bb:cc:00:00:01,192.168.2.10\n`, []);
    expect(plan.files[0].content).toBe('aa:bb:cc:00:00:01,192.168.2.10\n');
    expect(plan.shortened).toEqual([{ mac: 'aa:bb:cc:00:00:01', original: comment }]);
  });

  it('uses an empty label for a commented-out config line and lists it', () => {
    const plan = planMigration('#dhcp-host=aa:bb:cc:00:00:09,192.168.2.9\ndhcp-host=aa:bb:cc:00:00:01,192.168.2.10\n', []);
    expect(plan.files[0].content).toBe('aa:bb:cc:00:00:01,192.168.2.10\n');
    expect(plan.shortened).toEqual([{ mac: 'aa:bb:cc:00:00:01', original: 'dhcp-host=aa:bb:cc:00:00:09,192.168.2.9' }]);
  });

  it('uses an empty label for a comment with a control character', () => {
    const plan = planMigration('# a\u0007b\ndhcp-host=aa:bb:cc:00:00:01,192.168.2.10\n', []);
    expect(plan.files[0].content).toBe('aa:bb:cc:00:00:01,192.168.2.10\n');
    expect(plan.shortened).toHaveLength(1);
  });

  it('skips an identical existing file and conflicts on another address', () => {
    const line = 'dhcp-host=aa:bb:cc:00:00:01,192.168.2.10\n';
    const same = planMigration(line, [{ mac: 'aa:bb:cc:00:00:01', ip: '192.168.2.10', label: 'x' }]);
    expect(same.files).toEqual([]);
    expect(same.skipped).toEqual(['aa:bb:cc:00:00:01']);
    expect(same.newDomainConf).not.toContain('dhcp-host=');
    const other = planMigration(line, [{ mac: 'aa:bb:cc:00:00:01', ip: '192.168.2.99', label: '' }]);
    expect(other.conflicts).toHaveLength(1);
    expect(other.files).toEqual([]);
    expect(other.newDomainConf).toBe(line);
  });

  it('conflicts on a non canonical address, a repeated MAC, a shared address and an existing owner', () => {
    expect(planMigration('dhcp-host=aa:bb:cc:00:00:01,192.168.2.010\n', []).conflicts).toHaveLength(1);
    expect(
      planMigration('dhcp-host=aa:bb:cc:00:00:01,192.168.2.10\ndhcp-host=AA-BB-CC-00-00-01,192.168.2.11\n', []).conflicts,
    ).toHaveLength(2);
    expect(
      planMigration('dhcp-host=aa:bb:cc:00:00:01,192.168.2.10\ndhcp-host=aa:bb:cc:00:00:03,192.168.2.10\n', []).conflicts,
    ).toHaveLength(2);
    expect(
      planMigration('dhcp-host=aa:bb:cc:00:00:01,192.168.2.10\n', [{ mac: 'aa:bb:cc:00:00:03', ip: '192.168.2.10', label: '' }])
        .conflicts,
    ).toHaveLength(1);
  });

  it('carries a line it cannot parse as a conflict, one per line, and writes nothing', () => {
    const conf = 'dhcp-host=aa:bb:cc:00:00:01,192.168.2.10,laptop\ndhcp-host=aa:bb:cc:00:00:03,192.168.2.11\ndhcp-host=zz,1.2.3.4\n';
    const plan = planMigration(conf, []);
    expect(plan.conflicts.filter((c) => /^line (1|3):/.test(c))).toHaveLength(2);
    expect(plan.files).toEqual([]);
    expect(plan.newDomainConf).toBe(conf);
  });
});

describe('main', () => {
  let dir: string;
  let domainConf: string;
  let hostsDir: string;
  let backupDir: string;
  let log: string[];
  let domain: string;
  const run = (argv: string[], uid = 0) =>
    main(argv, { domainConf, hostsDir, backupDir, uid, now: () => new Date('2026-12-05T10:00:00Z'), log: (l) => log.push(l) });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'migrate-dhcp-'));
    domainConf = path.join(dir, 'domain.conf');
    hostsDir = path.join(dir, 'hosts.d');
    backupDir = path.join(dir, 'backups');
    domain = domainFor(hostsDir);
    await fs.writeFile(domainConf, domain, { mode: 0o640 });
    await fs.chmod(domainConf, 0o640);
    log = [];
    mockedExec.execute_argv.mockReset().mockResolvedValue(ok);
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('refuses to run unless root, touching nothing', async () => {
    expect(await run([], 1000)).toBe(1);
    expect(await fs.readFile(domainConf, 'utf8')).toBe(domain);
    await expect(fs.access(hostsDir)).rejects.toThrow();
  });

  it('prints the plan on --dry-run and writes nothing', async () => {
    expect(await run(['--dry-run'])).toBe(0);
    expect(log.join('\n')).toContain('aa-bb-cc-00-00-01.conf');
    expect(await fs.readdir(dir)).toEqual(['domain.conf']);
    expect(mockedExec.execute_argv).not.toHaveBeenCalled();
  });

  it('exits 1 before writing anything on a conflict', async () => {
    await fs.writeFile(domainConf, `${domain}dhcp-host=aa:bb:cc:00:00:07,1.2.3\n`);
    expect(await run([])).toBe(1);
    expect(await fs.readdir(dir)).toEqual(['domain.conf']);
  });

  it('backs up, writes the files at 0644, keeps the mode of domain.conf and tests with dnsmasq', async () => {
    expect(await run([])).toBe(0);
    // dnsmasq loads every file of a conf-dir: the backup may sit neither there nor in the hosts dir.
    expect((await fs.readdir(dir)).filter((n) => n.includes('backup'))).toEqual(['backups']);
    expect((await fs.readdir(hostsDir)).some((n) => n.includes('backup'))).toBe(false);
    const backups = await fs.readdir(backupDir);
    expect(backups).toEqual(['domain.conf.backup-dhcp-2026-12-05T10-00-00-000Z']);
    expect(await fs.readFile(path.join(backupDir, backups[0]), 'utf8')).toBe(domain);
    expect((await fs.stat(backupDir)).mode & 0o777).toBe(0o700);
    expect((await fs.readdir(hostsDir)).sort()).toEqual(
      ['02-00-00-00-00-0a.conf', 'aa-bb-cc-00-00-01.conf', 'aa-bb-cc-00-00-03.conf'],
    );
    expect((await fs.stat(path.join(hostsDir, 'aa-bb-cc-00-00-01.conf'))).mode & 0o777).toBe(0o644);
    expect((await fs.stat(domainConf)).mode & 0o777).toBe(0o640);
    expect(await fs.readFile(domainConf, 'utf8')).toContain(HEADER);
    expect(mockedExec.execute_argv).toHaveBeenCalledWith('dnsmasq', ['--test', '--conf-file=/dev/null', `--conf-dir=${dir}`]);
  });

  it('restores domain.conf and removes what it wrote when dnsmasq rejects the result', async () => {
    mockedExec.execute_argv.mockResolvedValue({ stdout: '', stderr: 'dnsmasq: bad option at line 3', exitCode: 1 });
    expect(await run([])).toBe(1);
    expect(await fs.readFile(domainConf, 'utf8')).toBe(domain);
    expect(await fs.readdir(hostsDir)).toEqual([]);
    expect(log.join('\n')).toContain('bad option at line 3');
  });

  it('keeps trying every rollback step when restoring domain.conf throws', async () => {
    mockedExec.execute_argv.mockResolvedValue({ stdout: '', stderr: 'bad', exitCode: 1 });
    const real = fs.rename.bind(fs);
    const spy = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      // The restore is the second rename onto domain.conf (the first installs the new content).
      if (String(to) === domainConf && renames++ === 1) throw new Error('disk full');
      return real(from, to);
    });
    let renames = 0;
    expect(await run([])).toBe(1);
    spy.mockRestore();
    expect(await fs.readdir(hostsDir)).toEqual([]);
    const out = log.join('\n');
    expect(out).toContain('restore');
    expect(out).toContain('FAILED (disk full)');
    expect(out).toContain('STILL FAILS');
    expect(mockedExec.execute_argv).toHaveBeenCalledTimes(2);
  });

  it('refuses a planned file name held by a file that is not a reservation', async () => {
    await fs.mkdir(hostsDir);
    await fs.writeFile(path.join(hostsDir, 'aa-bb-cc-00-00-01.conf'), 'hand written\n');
    expect(await run([])).toBe(1);
    expect(await fs.readFile(path.join(hostsDir, 'aa-bb-cc-00-00-01.conf'), 'utf8')).toBe('hand written\n');
    expect(await fs.readFile(domainConf, 'utf8')).toBe(domain);
    expect(log.join('\n')).toContain('not a reservation file');
  });

  it('lists files that are not reservations and leaves them alone', async () => {
    await fs.mkdir(hostsDir);
    await fs.writeFile(path.join(hostsDir, 'notes.conf'), 'hello\n');
    await fs.writeFile(path.join(hostsDir, 'backup.conf~'), 'ignored\n');
    await fs.mkdir(path.join(hostsDir, 'sub'));
    expect(await run(['--dry-run'])).toBe(0);
    expect(log.join('\n')).toContain('not a reservation file: notes.conf');
    expect(log.join('\n')).toContain('not a reservation file: sub');
    expect(log.join('\n')).not.toContain('backup.conf~');
    expect(await fs.readFile(path.join(hostsDir, 'notes.conf'), 'utf8')).toBe('hello\n');
  });
  it('prints the domain.conf lines it removes, on a dry run as on a real one', async () => {
    for (const argv of [['--dry-run'], []]) {
      log = [];
      expect(await run(argv)).toBe(0);
      const out = log.join('\n');
      expect(out).toContain('would remove from domain.conf, line 3: # Imprimante');
      expect(out).toContain('would remove from domain.conf, line 9: dhcp-host=aa:bb:cc:00:00:03,192.168.3.2');
    }
    expect(await fs.readFile(domainConf, 'utf8')).not.toContain('dhcp-host=');
  });

  it('refuses to migrate, writing nothing, unless domain.conf has dnsmasq read the hosts directory', async () => {
    await fs.writeFile(domainConf, domain.replace(`dhcp-hostsdir=${hostsDir}`, 'dhcp-hostsdir=/elsewhere'));
    for (const argv of [[], ['--dry-run']]) {
      log = [];
      expect(await run(argv)).toBe(1);
      expect(log.join('\n')).toContain(`dhcp-hostsdir=${hostsDir}`);
    }
    expect(await fs.readdir(dir)).toEqual(['domain.conf']);
  });

  it('treats a reservation file named after another MAC as foreign, and conflicts instead of overwriting it', async () => {
    await fs.mkdir(hostsDir);
    const misnamed = path.join(hostsDir, 'aa-bb-cc-00-00-01.conf');
    await fs.writeFile(misnamed, 'aa:bb:cc:00:00:02,192.168.2.50\n');
    await fs.writeFile(domainConf, `${domain}dhcp-host=aa:bb:cc:00:00:02,192.168.2.50\n`);
    expect(await run([])).toBe(1);
    expect(await fs.readFile(misnamed, 'utf8')).toBe('aa:bb:cc:00:00:02,192.168.2.50\n');
    expect(await fs.readdir(hostsDir)).toEqual(['aa-bb-cc-00-00-01.conf']);
    expect(await fs.readFile(domainConf, 'utf8')).toContain('dhcp-host=aa:bb:cc:00:00:02,192.168.2.50');
    expect(log.join('\n')).toContain('CONFLICT');
  });

  it('stops on a file of the directory it cannot read, writing nothing', async () => {
    await fs.mkdir(hostsDir);
    await fs.symlink('loop.conf', path.join(hostsDir, 'loop.conf'));
    await expect(run([])).rejects.toThrow(/ELOOP/);
    expect(await fs.readFile(domainConf, 'utf8')).toBe(domain);
    expect(await fs.readdir(dir)).toEqual(['domain.conf', 'hosts.d']);
  });

  it('puts back the times of domain.conf on a rollback, so no bridge reads as awaiting a restart', async () => {
    const then = new Date('2026-01-02T03:04:05Z');
    await fs.utimes(domainConf, then, then);
    mockedExec.execute_argv.mockResolvedValue({ stdout: '', stderr: 'bad', exitCode: 1 });
    expect(await run([])).toBe(1);
    const st = await fs.stat(domainConf);
    expect(st.mtime.getTime()).toBe(then.getTime());
    expect(st.atime.getTime()).toBe(then.getTime());
  });

  describe('--label', () => {
    it('labels a migrated MAC, given in any notation, over its comment', async () => {
      expect(await run(['--label', '02-00-00-00-00-0A=Scanner du bureau', '--label', 'aa:bb:cc:00:00:03= طابعة '])).toBe(0);
      expect(await fs.readFile(path.join(hostsDir, '02-00-00-00-00-0a.conf'), 'utf8'))
        .toBe('# Scanner du bureau\n02:00:00:00:00:0a,192.168.2.11\n');
      expect(await fs.readFile(path.join(hostsDir, 'aa-bb-cc-00-00-03.conf'), 'utf8'))
        .toBe('#  طابعة \naa:bb:cc:00:00:03,192.168.3.2\n');
    });

    it.each([
      [['--label', 'zz:00:00:00:00:01=x'], 'zz:00:00:00:00:01'],
      [['--label', 'no-equals-sign'], 'no-equals-sign'],
      [['--label', 'aa:bb:cc:00:00:01=a\nb'], 'control'],
      [['--label', `aa:bb:cc:00:00:01=${'猫'.repeat(65)}`], '64'],
      [['--label', 'aa:bb:cc:00:00:01=x', '--label', 'AA-BB-CC-00-00-01=y'], 'twice'],
      [['--label', '02:00:00:00:00:0f=x'], 'no dhcp-host= line'],
      [['--dryrun'], 'dryrun'],
      [['extra'], 'extra'],
    ])('refuses %j before writing anything', async (argv, said) => {
      expect(await run(argv)).toBe(1);
      expect(log.join('\n')).toContain(said);
      expect(await fs.readdir(dir)).toEqual(['domain.conf']);
      expect(mockedExec.execute_argv).not.toHaveBeenCalled();
    });
  });
});
