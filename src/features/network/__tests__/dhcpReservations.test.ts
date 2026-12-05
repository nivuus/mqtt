import { promises as fs } from 'fs';
import * as path from 'path';
import {
  Fixture, GUEST, LAPTOP, PRINTER, ROAMER, VM,
  listHosts, makeFixture, readHost, removeFixture, writeDomainConf, writeHost,
} from './dhcpReservationsHarness';

const PRINTER_FILE = '02-00-00-00-00-0a.conf';
const refusal = (failed: string, detail?: string) => ({ ok: false, failed, ...(detail !== undefined && { detail }) });

describe('DhcpReservationStore', () => {
  let f: Fixture;
  beforeEach(async () => { f = await makeFixture(); });
  afterEach(async () => { await removeFixture(f); });

  describe('changes', () => {
    it('writes exactly one 0644 file for a new reservation, with no HUP', async () => {
      const answer = await f.store.reserve({ mac: '02-00-00-00-00-0A', ip: '192.168.0.68', label: 'Imprimante du bureau' });
      expect(answer).toEqual({
        ok: true, mac: PRINTER, ip: '192.168.0.68', label: 'Imprimante du bureau',
        moves_at_renewal: false, signalled: [], not_running: [],
      });
      expect(await listHosts(f)).toEqual([PRINTER_FILE]);
      expect(await readHost(f, PRINTER_FILE)).toBe(`# Imprimante du bureau\n${PRINTER},192.168.0.68\n`);
      expect((await fs.stat(path.join(f.hostsDir, PRINTER_FILE))).mode & 0o777).toBe(0o644);
      expect(f.hupped).toEqual([]);
    });

    it('rewrites a changed reservation and HUPs every bridge, reporting those not running', async () => {
      await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' });
      const answer = await f.store.reserve({ mac: PRINTER, ip: '192.168.0.70' });
      expect(answer).toMatchObject({
        ok: true, ip: '192.168.0.70', moves_at_renewal: true,
        signalled: ['localBridge', 'publicBridge'], not_running: ['internalBridge'],
      });
      expect(await listHosts(f)).toEqual([PRINTER_FILE]);
      expect(await readHost(f, PRINTER_FILE)).toBe(`${PRINTER},192.168.0.70\n`);
    });

    it('changes the reservation of a device that is no longer connected', async () => {
      await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' });
      f.devices = f.devices.filter((d) => d.mac !== PRINTER);
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.71' }))
        .toMatchObject({ ok: true, moves_at_renewal: false });
    });

    it('rewrites an identical reservation and HUPs every bridge again (a repeated click is a change)', async () => {
      await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68', label: 'Imprimante du bureau' });
      const again = await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68', label: 'Imprimante du bureau' });
      expect(again).toEqual({
        ok: true, mac: PRINTER, ip: '192.168.0.68', label: 'Imprimante du bureau',
        moves_at_renewal: false, signalled: ['localBridge', 'publicBridge'], not_running: ['internalBridge'],
      });
      expect(await readHost(f, PRINTER_FILE)).toBe(`# Imprimante du bureau\n${PRINTER},192.168.0.68\n`);
    });

    it('answers bridge-down for a reservation whose network is down, and still releases it', async () => {
      await f.store.reserve({ mac: VM, ip: '192.168.3.21' });
      f.bridges = f.bridges.filter((b) => b.name !== 'internalBridge');
      f.devices = f.devices.filter((d) => d.mac !== VM);
      expect(await f.store.reserve({ mac: VM, ip: '192.168.3.22' })).toEqual(refusal('bridge-down', 'internalBridge'));
      expect(await f.store.reserve({ mac: VM, ip: '192.168.0.40' })).toEqual(refusal('bridge-down', 'internalBridge'));
      expect(await f.store.release({ mac: VM })).toMatchObject({ ok: true });
    });

    it('keeps wrong-network for a reservation outside every network while all bridges are up', async () => {
      await writeHost(f, '02-00-00-00-00-0b.conf', '02:00:00:00:00:0b,10.9.9.9\n');
      expect(await f.store.reserve({ mac: '02:00:00:00:00:0b', ip: '192.168.0.40' })).toEqual(refusal('wrong-network'));
    });

    it('releases a reservation: removes the file and HUPs', async () => {
      await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68', label: 'Imprimante du bureau' });
      const answer = await f.store.release({ mac: '02:00:00:00:00:0A' });
      expect(answer).toEqual({
        ok: true, mac: PRINTER, ip: '192.168.0.68', label: 'Imprimante du bureau',
        moves_at_renewal: false, signalled: ['localBridge', 'publicBridge'], not_running: ['internalBridge'],
      });
      expect(await listHosts(f)).toEqual([]);
    });

    it('refuses to release an unknown MAC', async () => {
      expect(await f.store.release({ mac: PRINTER })).toEqual({ ok: false, failed: 'unknown-reservation' });
    });

    it('answers write when the file cannot be written, and leaves no temp file', async () => {
      const spy = jest.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('EIO'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' })).toEqual({ ok: false, failed: 'write', detail: 'EIO' });
      spy.mockRestore();
      expect(await listHosts(f)).toEqual([]);
    });
  });

  describe('refusals', () => {

    it('refuses a malformed or multicast MAC', async () => {
      expect(await f.store.reserve({ mac: 'zz:00:00:00:00:00', ip: '192.168.0.68' })).toEqual(refusal('invalid', 'mac'));
      expect(await f.store.reserve({ mac: '01:00:5e:00:00:01', ip: '192.168.0.68' })).toEqual(refusal('invalid', 'mac'));
      expect(await f.store.release({ mac: 42 })).toEqual(refusal('invalid', 'mac'));
    });

    it('refuses a malformed IP', async () => {
      expect(await f.store.reserve({ mac: PRINTER, ip: 7 })).toEqual(refusal('invalid', 'ip'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.300' })).toEqual(refusal('invalid', 'ip'));
    });

    it.each(['192.168.0.01', '192.168.0.070', '192.168.00.70', '192.168.0.+7', '192.168.0.7 '])(
      'refuses the non-canonical address %j, which dnsmasq would not read as written', async (ip) => {
        expect(await f.store.reserve({ mac: PRINTER, ip })).toEqual(refusal('invalid', 'ip'));
        expect(await listHosts(f)).toEqual([]);
      });

    it('compares a canonical address with entries numerically, however they spell it', async () => {
      await writeDomainConf(f, `dhcp-host=${LAPTOP},192.168.0.060\n`);
      await writeHost(f, 'aa-bb-cc-00-00-04.conf', `${VM},192.168.0.061\n`);
      f.devices.push({ mac: ROAMER, ip: '192.168.0.090', bridge: 'localBridge', fromLease: true });
      f.devices[0].ip = '192.168.0.068';
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.60' })).toEqual(refusal('address-taken'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.61' })).toEqual(refusal('address-taken'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.90' })).toEqual(refusal('address-leased'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' })).toMatchObject({ ok: true, moves_at_renewal: false });
    });

    it('refuses a MAC that is neither connected nor reserved', async () => {
      expect(await f.store.reserve({ mac: '02:00:00:00:00:99', ip: '192.168.0.90' })).toEqual(refusal('not-connected'));
    });

    it('refuses the guest network, by the device or by the address', async () => {
      expect(await f.store.reserve({ mac: GUEST, ip: '192.168.2.40' })).toEqual(refusal('guest-network'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.2.40' })).toEqual(refusal('guest-network'));
    });

    it('refuses an address on another network than the device', async () => {
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.3.9' })).toEqual(refusal('wrong-network'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '10.0.0.9' })).toEqual(refusal('wrong-network'));
    });

    it.each(['192.168.0.1', '192.168.0.0', '192.168.0.255'])('refuses the reserved address %s', async (ip) => {
      expect(await f.store.reserve({ mac: PRINTER, ip })).toEqual(refusal('reserved-address'));
    });

    it("refuses an address reserved by another MAC's file", async () => {
      await f.store.reserve({ mac: LAPTOP, ip: '192.168.0.60' });
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.60' })).toEqual(refusal('address-taken'));
    });

    it("refuses an address held by another MAC's lease", async () => {
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.50' })).toEqual(refusal('address-leased'));
    });

    it('treats a legacy domain.conf line as taken, and refuses to touch its MAC', async () => {
      await writeDomainConf(f, `# Laptop\ndhcp-host=${LAPTOP.toUpperCase()},192.168.0.60\n`);
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.60' })).toEqual(refusal('address-taken'));
      expect(await f.store.reserve({ mac: LAPTOP, ip: '192.168.0.61' })).toEqual(refusal('legacy'));
      expect(await f.store.release({ mac: LAPTOP })).toEqual(refusal('legacy'));
    });

    it('refuses a label of 65 code points, and one with a line break', async () => {
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68', label: '猫'.repeat(65) })).toEqual(refusal('invalid', 'label'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68', label: 'a\nb' })).toEqual(refusal('invalid', 'label'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68', label: 3 })).toEqual(refusal('invalid', 'label'));
      expect(await listHosts(f)).toEqual([]);
    });

    it('accepts a label of 64 code points in any script', async () => {
      const label = '🐈'.repeat(32) + 'قطة'.repeat(10) + 'x'.repeat(2);
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68', label })).toMatchObject({ ok: true, label });
    });
  });

  describe('pending restart', () => {
    it('refuses any change touching a bridge started before domain.conf last changed', async () => {
      await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' });
      f.domainConfChangedAt = 2000;
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.70' })).toEqual({ ok: false, failed: 'pending-restart' });
      expect(await f.store.reserve({ mac: LAPTOP, ip: '192.168.0.50' })).toEqual({ ok: false, failed: 'pending-restart' });
      expect(await f.store.release({ mac: PRINTER })).toEqual({ ok: false, failed: 'pending-restart' });
      expect((await f.store.snapshot()).stale_bridges).toEqual(['localBridge', 'publicBridge']);
    });

    it('never counts a bridge that is not running as stale (Review Focus 3)', async () => {
      f.domainConfChangedAt = 2000;
      f.bridges[2].startedAt = 3000;
      expect((await f.store.snapshot()).stale_bridges).toEqual(['localBridge']);
      expect(await f.store.reserve({ mac: VM, ip: '192.168.3.21' })).toMatchObject({ ok: true });
    });

    it('counts a running instance with no known start time as stale', async () => {
      delete f.bridges[0].startedAt;
      expect((await f.store.snapshot()).stale_bridges).toEqual(['localBridge']);
    });
  });

  it('lets exactly one of two concurrent reservations of an address succeed (Review Focus 4)', async () => {
    const answers = await Promise.all([
      f.store.reserve({ mac: PRINTER, ip: '192.168.0.90' }),
      f.store.reserve({ mac: LAPTOP, ip: '192.168.0.90' }),
    ]);
    expect(answers.map((a: { ok: boolean; failed?: string }) => a.ok ? 'ok' : a.failed).sort()).toEqual(['address-taken', 'ok']);
    expect(await listHosts(f)).toHaveLength(1);
  });

  it('reads a snapshot in turn with the changes', async () => {
    await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' });
    const [, snap] = await Promise.all([f.store.release({ mac: PRINTER }), f.store.snapshot()]);
    expect(snap.reservations).toEqual([]);
  });

  it('keeps serving after a change whose host read failed', async () => {
    const devices = f.deps.devices;
    f.deps.devices = jest.fn().mockRejectedValueOnce(new Error('ip neigh failed')).mockImplementation(devices);
    const first = f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' });
    const second = f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' });
    await expect(first).rejects.toThrow('ip neigh failed');
    expect(await second).toMatchObject({ ok: true });
  });

  it('uses the lease, not the ARP entry, for the current address (Review Focus 5)', async () => {
    f.devices.push(
      { mac: ROAMER, ip: '192.168.0.80', bridge: 'localBridge', fromLease: false },
      { mac: ROAMER, ip: '192.168.0.81', bridge: 'localBridge', fromLease: true },
    );
    expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.81' })).toEqual({ ok: false, failed: 'address-leased' });
    expect(await f.store.reserve({ mac: LAPTOP, ip: '192.168.0.80' })).toMatchObject({ ok: true });
    await f.store.release({ mac: LAPTOP });
    expect(await f.store.reserve({ mac: ROAMER, ip: '192.168.0.81' })).toMatchObject({ ok: true, moves_at_renewal: false });
    await f.store.release({ mac: ROAMER });
    expect(await f.store.reserve({ mac: ROAMER, ip: '192.168.0.80' })).toMatchObject({ ok: true, moves_at_renewal: true });
  });

  describe('files the store does not own', () => {
    it('lists them as foreign and leaves them alone', async () => {
      await writeHost(f, 'printer.conf', `${LAPTOP},192.168.0.68\n`);
      await writeHost(f, '.02-00-00-00-00-0a.conf.0123.tmp', 'leftover');
      await writeHost(f, 'old.conf~', 'backup');
      await fs.mkdir(path.join(f.hostsDir, 'sub'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.70' })).toMatchObject({ ok: true });
      const snap = await f.store.snapshot();
      expect(snap.foreign).toEqual(['printer.conf', 'sub']);
      expect(snap.reservations).toEqual([{ mac: PRINTER, ip: '192.168.0.70', label: '', bridge: 'localBridge' }]);
      expect(await readHost(f, 'printer.conf')).toBe(`${LAPTOP},192.168.0.68\n`);
    });

    it('counts the addresses a foreign file gives as taken, best effort, naming the file', async () => {
      await writeHost(f, 'printer.conf', `# by hand\n${ROAMER},192.168.0.068,printer\nnot a host line\n`);
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' })).toEqual(refusal('address-taken', 'printer.conf'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.69' })).toMatchObject({ ok: true });
    });

    it('refuses to reserve a MAC a foreign file names, naming the file', async () => {
      await writeHost(f, 'hand.conf', `${PRINTER.toUpperCase()},192.168.0.99\n`);
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' })).toEqual(refusal('address-taken', 'hand.conf'));
      expect(await listHosts(f)).toEqual(['hand.conf']);
    });

    it('treats a reservation file named after another MAC as foreign, never as that MAC\'s', async () => {
      await writeHost(f, 'aa-bb-cc-00-00-09.conf', `${PRINTER},192.168.0.69\n`);
      expect((await f.store.snapshot()).foreign).toEqual(['aa-bb-cc-00-00-09.conf']);
      expect(await f.store.release({ mac: PRINTER })).toEqual(refusal('unknown-reservation'));
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' })).toEqual(refusal('address-taken', 'aa-bb-cc-00-00-09.conf'));
      expect(await readHost(f, 'aa-bb-cc-00-00-09.conf')).toBe(`${PRINTER},192.168.0.69\n`);
    });

    it('never overwrites or removes a foreign file that bears a MAC file name', async () => {
      await writeHost(f, PRINTER_FILE, 'dhcp-host=whatever\n');
      expect(await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' })).toEqual({ ok: false, failed: 'write', detail: PRINTER_FILE });
      expect(await f.store.release({ mac: PRINTER })).toEqual({ ok: false, failed: 'unknown-reservation' });
      expect(await readHost(f, PRINTER_FILE)).toBe('dhcp-host=whatever\n');
    });
  });

  describe('snapshot', () => {
    it('lists reservations and legacy lines with the bridge of their address', async () => {
      await f.store.reserve({ mac: VM, ip: '192.168.3.21', label: 'VM' });
      await f.store.reserve({ mac: PRINTER, ip: '192.168.0.68' });
      await writeDomainConf(f, `dhcp-host=${LAPTOP},192.168.0.60\ndhcp-host=${ROAMER},10.9.9.9\n`);
      f.bridges = f.bridges.filter((b) => b.name !== 'internalBridge');
      const snap = await f.store.snapshot();
      expect(snap.reservations).toEqual([
        { mac: PRINTER, ip: '192.168.0.68', label: '', bridge: 'localBridge' },
        { mac: VM, ip: '192.168.3.21', label: 'VM', bridge: null },
      ]);
      expect(snap.legacy).toEqual([
        { mac: LAPTOP, ip: '192.168.0.60', bridge: 'localBridge' },
        { mac: ROAMER, ip: '10.9.9.9', bridge: null },
      ]);
      expect(await f.store.release({ mac: VM })).toMatchObject({ ok: true });
    });

    it('says the hosts directory is configured only when domain.conf names it', async () => {
      expect((await f.store.snapshot()).hostsdir_configured).toBe(false);
      await writeDomainConf(f, `dhcp-hostsdir=${f.hostsDir}/other\n#dhcp-hostsdir=${f.hostsDir}\n`);
      expect((await f.store.snapshot()).hostsdir_configured).toBe(false);
      await writeDomainConf(f, `address=/x/1.2.3.4\ndhcp-hostsdir=${f.hostsDir}\n`);
      expect((await f.store.snapshot()).hostsdir_configured).toBe(true);
    });
  });
});
