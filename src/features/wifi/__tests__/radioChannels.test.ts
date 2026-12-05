// src/features/wifi/__tests__/radioChannels.test.ts

import * as fs from 'fs';
import * as path from 'path';
import {
  block, configuredRadio, dfsAvailable, liveRadio, parseChannels, phyOf, radioOptions, setRadio,
} from '../radioChannels';

// `iw phy phy1 channels` on the server (2026-12-05): the 5 GHz radio, regulatory domain FR.
const IW = fs.readFileSync(path.join(__dirname, 'fixtures', 'iw-phy-channels-5ghz.txt'), 'utf8');
const VHT = '[MAX-MPDU-11454][RXLDPC][VHT160-80PLUS80][SHORT-GI-80][SHORT-GI-160]';

// The radio's section of /etc/hostapd/5Ghz.conf on the server (2026-12-05), then one BSS.
const RADIO = [
  'interface=wlp10s0',
  'hw_mode=a',
  'channel=36',
  'ieee80211n=1',
  'ieee80211ac=1',
  'ht_capab=[HT40+][SHORT-GI-20][SHORT-GI-40][LDPC][TX-STBC][RX-STBC1][MAX-AMSDU-7935]',
  `vht_capab=${VHT}`,
  'vht_oper_chwidth=1',
  'vht_oper_centr_freq_seg0_idx=42',
  'vht_oper_centr_freq_seg1_idx=0',
  'ssid=home',
  'bss=wlp10s1',
  'ssid=guests',
  'channel=999',
  '',
].join('\n');

describe('the channels iw lists', () => {
  const channels = parseChannels(IW);

  it('reads every 5 GHz channel with its radar listen and widths', () => {
    const c52 = channels.find((c) => c.number === 52)!;
    expect(c52).toMatchObject({ radar: true, noIr: true, cacMs: 60000 });
    expect(channels.find((c) => c.number === 36)).toMatchObject({ radar: false, noIr: false, cacMs: 0 });
    // This radio does not list 68-96 at all (the regulatory domain leaves them out).
    expect(channels.some((c) => c.number === 68)).toBe(false);
    expect(parseChannels('Band 2:\n\t* 5340 MHz [68] (disabled)\n')[0].disabled).toBe(true);
  });

  it('offers no channel where an access point may never transmit', () => {
    const options = radioOptions(channels, VHT);
    // 169 and 173 are "No IR" without radar: nothing may ever start there.
    expect(options.some((o) => o.channel === 169 || o.channel === 173)).toBe(false);
    // 68-96 are absent, so no block reaches into them.
    expect(options.some((o) => o.channel === 64 && o.width === 160)).toBe(true);
    expect(options.some((o) => o.channel >= 68 && o.channel <= 96)).toBe(false);
  });

  it('marks a block touching a radar channel as listening first', () => {
    const options = radioOptions(channels, VHT);
    expect(options.find((o) => o.channel === 36 && o.width === 80)).toEqual({ channel: 36, width: 80, dfs: false, cacSeconds: 0, radarChannels: [] });
    // 36 at 160 MHz spans 36-64, half of it radar channels.
    expect(options.find((o) => o.channel === 36 && o.width === 160)).toEqual({ channel: 36, width: 160, dfs: true, cacSeconds: 60, radarChannels: [52, 56, 60, 64] });
  });

  it('offers 160 MHz only when the radio says it can', () => {
    expect(radioOptions(channels, '[RXLDPC][SHORT-GI-80]').some((o) => o.width === 160)).toBe(false);
  });
});

describe('the 40 MHz pair hostapd accepts', () => {
  // hostapd 2.10 src/common/hw_features_common.c, allowed_ht40_channel_pair(): the low channel of a pair.
  const ALLOWED = [36, 44, 52, 60, 100, 108, 116, 124, 132, 140, 149, 157, 165, 173, 184, 192];

  it('is written for every offered option wider than 20 MHz', () => {
    for (const o of radioOptions(parseChannels(IW), VHT).filter((x) => x.width > 20)) {
      const out = setRadio(RADIO, { channel: o.channel, width: o.width });
      const plus = /ht_capab=\[HT40\+\]/.test(out);
      const low = plus ? o.channel : o.channel - 4;
      expect({ option: o, low: ALLOWED.includes(low) }).toEqual({ option: o, low: true });
      // The pair lies inside the block the width names.
      expect(block(o.channel, o.width).members).toContain(plus ? o.channel + 4 : o.channel - 4);
    }
  });
});

describe('the width blocks', () => {
  it('centres each width as 802.11 does', () => {
    expect(block(36, 40)).toEqual({ members: [36, 40], centre: 38 });
    expect(block(44, 80)).toEqual({ members: [36, 40, 44, 48], centre: 42 });
    expect(block(100, 160).centre).toBe(114);
    expect(block(157, 80)).toEqual({ members: [149, 153, 157, 161], centre: 155 });
    expect(block(48, 20)).toEqual({ members: [48], centre: 48 });
  });
});

describe('the radio lines', () => {
  it('reads the server radio as channel 36 at 80 MHz', () => {
    expect(configuredRadio(RADIO)).toEqual({ channel: 36, width: 80 });
  });

  it('writes back exactly the server values for 36 at 80 MHz', () => {
    expect(setRadio(RADIO, { channel: 36, width: 80 })).toBe(RADIO);
  });

  it('writes the secondary side, the width and the centre, in the radio section only', () => {
    const out = setRadio(RADIO, { channel: 48, width: 40 });
    expect(out).toContain('channel=48\n');
    expect(out).toContain('ht_capab=[HT40-][SHORT-GI-20]');
    expect(out).toContain('vht_oper_chwidth=0\n');
    expect(out).toContain('vht_oper_centr_freq_seg0_idx=46\n');
    expect(out).toContain('bss=wlp10s1\nssid=guests\nchannel=999\n');
    expect(configuredRadio(out)).toEqual({ channel: 48, width: 40 });
  });

  it('drops the 40 MHz side at 20 MHz and names the channel as centre', () => {
    const out = setRadio(RADIO, { channel: 40, width: 20 });
    expect(out).toContain('ht_capab=[SHORT-GI-20]');
    expect(out).toContain('vht_oper_centr_freq_seg0_idx=40\n');
    expect(configuredRadio(out)).toEqual({ channel: 40, width: 20 });
  });

  it('writes 160 MHz as chwidth 2 with the block centre', () => {
    const out = setRadio(RADIO, { channel: 100, width: 160 });
    expect(out).toContain('vht_oper_chwidth=2\n');
    expect(out).toContain('vht_oper_centr_freq_seg0_idx=114\n');
    expect(out).toContain('ht_capab=[HT40+]');
  });

  it('adds lines a radio file lacks before its first bss', () => {
    const bare = 'interface=wlp10s0\nhw_mode=a\nchannel=36\nssid=home\nbss=wlp10s1\nssid=guests\n';
    const out = setRadio(bare, { channel: 44, width: 80 });
    expect(out.indexOf('vht_oper_chwidth=1')).toBeLessThan(out.indexOf('bss=wlp10s1'));
    // 44 is the low channel of its 40 MHz pair (44+48): its secondary is above, whatever the width.
    expect(out).toContain('ht_capab=[HT40+]');
  });
});

describe('what the radio really does', () => {
  const info = 'Interface wlp10s0\n\tifindex 7\n\twiphy 1\n\tchannel 36 (5180 MHz), width: 80 MHz, center1: 5210 MHz\n';

  it('reads the live channel and width, and the phy', () => {
    expect(liveRadio(info)).toEqual({ channel: 36, width: 80 });
    expect(phyOf(info)).toBe('phy1');
    expect(liveRadio('Interface wlp10s0\n\twiphy 1\n')).toBeUndefined();
  });

  it('tells a radar channel whose listen is over', () => {
    expect(dfsAvailable(IW, 52)).toBe(false);
    expect(dfsAvailable(IW.replace(/(\[52\][\s\S]*?)DFS state: usable[^\n]*/, '$1DFS state: available'), 52)).toBe(true);
  });
});
