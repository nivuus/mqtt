// src/features/wifi/__tests__/radioChange.test.ts

import * as fs from 'fs';
import * as path from 'path';
import { RadioHost, changeRadio, readRadio } from '../radioChange';
import { configuredRadio } from '../radioChannels';

const IW = fs.readFileSync(path.join(__dirname, 'fixtures', 'iw-phy-channels-5ghz.txt'), 'utf8');
const FIVE = [
  'interface=wlp10s0', 'hw_mode=a', 'channel=36',
  'ht_capab=[HT40+][SHORT-GI-20]', 'vht_capab=[VHT160-80PLUS80]',
  'vht_oper_chwidth=1', 'vht_oper_centr_freq_seg0_idx=42', 'ssid=home', '',
].join('\n');
const TWO = 'interface=wlp11s0\nhw_mode=g\nchannel=6\nssid=home\n';

/** A host whose radio follows the file on each restart, unless `follows` says otherwise. */
function host(follows: (file: string) => boolean = () => true, iwPhy = IW.replace(/DFS state: usable/g, 'DFS state: available')) {
  const files = new Map([['/2.4', TWO], ['/5', FIVE]]);
  let running = configuredRadio(FIVE)!;
  const reports: string[] = [];
  const h: RadioHost = {
    read: async (p) => files.get(p)!,
    write: async (p, c) => { files.set(p, c); },
    restart: async () => {
      const file = files.get('/5')!;
      if (follows(file)) running = configuredRadio(file)!;
      return { ok: true, detail: 'restarted' };
    },
    iw: async (args) => (args[0] === 'phy' ? iwPhy
      : `Interface wlp10s0\n\twiphy 1\n\tchannel ${running.channel} (5180 MHz), width: ${running.width} MHz\n`),
    sleep: async () => undefined,
    report: async (m) => { reports.push(m); },
  };
  return { h, files, reports, running: () => running };
}

describe('changing the 5 GHz radio', () => {
  it('offers the channels the hardware lists, and reads what runs', async () => {
    const { h } = host();
    const state = await readRadio(h, '/5');
    expect(state).toMatchObject({ iface: 'wlp10s0', live: { channel: 36, width: 80 }, configured: { channel: 36, width: 80 } });
    expect(state!.options.some((o) => o.channel === 44 && o.width === 80)).toBe(true);
    expect(await readRadio(h, '/2.4')).toBeUndefined();
  });

  it('writes the file and counts the change once the radio runs it', async () => {
    const { h, files, running } = host();
    const result = await changeRadio(h, ['/2.4', '/5'], { band: '5', channel: 44, width: 40 });
    expect(result).toEqual({ ok: true, action: 'radio', ssid: '', applied: 'restart' });
    expect(configuredRadio(files.get('/5')!)).toEqual({ channel: 44, width: 40 });
    expect(running()).toEqual({ channel: 44, width: 40 });
  });

  it('puts the previous file back when the radio never gets there', async () => {
    const { h, files, running, reports } = host((file) => !file.includes('channel=52'));
    const result = await changeRadio(h, ['/2.4', '/5'], { band: '5', channel: 52, width: 80 });
    expect(result).toMatchObject({ ok: false, action: 'radio', failed: 'apply', rolledBack: true });
    expect(result.detail).toBe('channel 36 at 80 MHz');
    expect(files.get('/5')).toBe(FIVE);
    expect(running()).toEqual({ channel: 36, width: 80 });
    expect(reports.some((r) => r.includes('restoring the previous settings'))).toBe(true);
  });

  it('counts a 160 MHz change on 36 once its radar channels (52-64) are listened, not 36 itself', async () => {
    const { h } = host();
    expect(await changeRadio(h, ['/5'], { band: '5', channel: 36, width: 160 })).toMatchObject({ ok: true });
    // With the radar channels still listening, it never counts, and the old settings come back.
    const waiting = host(() => true, IW);
    expect(await changeRadio(waiting.h, ['/5'], { band: '5', channel: 36, width: 160 }))
      .toMatchObject({ ok: false, failed: 'apply', rolledBack: true, detail: 'channel 36, radar listen not over' });
  });

  it('still puts the previous file back when the host fails after the first write', async () => {
    const t = host();
    const restart = t.h.restart;
    let calls = 0;
    t.h.restart = async () => { calls += 1; if (calls === 1) throw new Error('systemctl vanished'); return restart(); };
    const result = await changeRadio(t.h, ['/5'], { band: '5', channel: 44, width: 80 });
    expect(result).toMatchObject({ ok: false, failed: 'apply', detail: 'systemctl vanished', rolledBack: true });
    expect(t.files.get('/5')).toBe(FIVE);
  });

  it('never changes the 2.4 GHz radio', async () => {
    const { h, files } = host();
    expect(await changeRadio(h, ['/2.4', '/5'], { band: '2.4', channel: 1, width: 20 }))
      .toMatchObject({ ok: false, failed: 'band-locked', detail: '2.4' });
    expect(files.get('/2.4')).toBe(TWO);
  });

  it('refuses a channel or width the radio does not offer, and a non-change', async () => {
    const { h, files } = host();
    expect(await changeRadio(h, ['/5'], { band: '5', channel: 169, width: 20 })).toMatchObject({ failed: 'invalid', detail: 'channel' });
    expect(await changeRadio(h, ['/5'], { band: '5', channel: 36, width: 30 })).toMatchObject({ failed: 'invalid', detail: 'width' });
    expect(await changeRadio(h, ['/5'], { band: '5', channel: 36, width: 80 })).toMatchObject({ failed: 'no-change' });
    expect(files.get('/5')).toBe(FIVE);
  });
});
