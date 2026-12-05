// src/features/wifi/radioChannels.ts
//
// The 5 GHz radio's channel and width: which ones the hardware and the regulatory domain
// allow (read from `iw phy <phy> channels`, never a table of our own), and the hostapd
// lines that select one. Pure: text in, values out.
//
// A width is a block of adjacent 20 MHz channels: 40 MHz pairs them from 36 (and from
// 149), 80 MHz groups four, 160 MHz eight. The block's centre channel is what hostapd's
// `vht_oper_centr_freq_seg0_idx` names; `ht_capab` says on which side of the primary
// channel the 40 MHz secondary sits. There is no maintained library for this arithmetic
// in Node; it is the 802.11 channelisation itself (IEEE 802.11-2020, 21.3.14).

import { keyOf, sections } from './hostapdConfigText';

export type Width = 20 | 40 | 80 | 160;
export const WIDTHS: readonly Width[] = [20, 40, 80, 160];

export interface Channel {
  number: number;
  mhz: number;
  disabled: boolean;
  noIr: boolean; // "No IR": no transmission may start here; on a radar channel, until the listen ends
  radar: boolean; // DFS: the radio listens before it may transmit, and leaves on radar
  cacMs: number; // how long it listens first (0 off DFS)
  widths: Set<string>; // as iw lists them: 20MHz, HT40-, HT40+, VHT80, VHT160
}

/** Parses `iw phy <phy> channels`; only the 5 GHz band (channels 32 to 177). */
export function parseChannels(text: string): Channel[] {
  const out: Channel[] = [];
  let current: Channel | undefined;
  for (const line of text.split('\n')) {
    const head = /^\s*\* (\d+)(?:\.\d+)? MHz \[(\d+)\](.*)$/.exec(line);
    if (head) {
      const number = Number(head[2]);
      current = number >= 32 && number <= 177
        ? { number, mhz: Number(head[1]), disabled: /disabled/.test(head[3]), noIr: false, radar: false, cacMs: 0, widths: new Set() }
        : undefined;
      if (current) out.push(current);
      continue;
    }
    if (!current) continue;
    if (/Radar detection/.test(line)) current.radar = true;
    if (/No IR/.test(line)) current.noIr = true;
    const cac = /DFS CAC time: (\d+) ms/.exec(line);
    if (cac) current.cacMs = Number(cac[1]);
    const widths = /Channel widths: (.*)$/.exec(line);
    if (widths) widths[1].trim().split(/\s+/).forEach((w) => current!.widths.add(w));
  }
  return out;
}

/** The first channel of the block of `width` MHz holding `channel` (blocks start at 36 and at 149). */
function blockStart(channel: number, width: Width): number {
  const base = channel >= 149 ? 149 : 36;
  const span = width / 5;
  return base + Math.floor((channel - base) / span) * span;
}

/** The channels of the block of `width` holding `channel`, and its centre channel. */
export function block(channel: number, width: Width): { members: number[]; centre: number } {
  if (width === 20) return { members: [channel], centre: channel };
  const start = blockStart(channel, width);
  const members = Array.from({ length: width / 20 }, (_, i) => start + 4 * i);
  return { members, centre: start + width / 10 - 2 };
}

const IW_WIDTH: Record<Width, (channel: number, centre: number) => string> = {
  20: () => '20MHz',
  40: (channel, centre) => (channel < centre ? 'HT40+' : 'HT40-'),
  80: () => 'VHT80',
  160: () => 'VHT160',
};

/** The radio's VHT capabilities allow 160 MHz. */
export const supports160 = (vhtCapab: string): boolean => /\[VHT160(-80PLUS80)?\]/.test(vhtCapab);

export interface RadioOption {
  channel: number;
  width: Width;
  dfs: boolean; // some channel of the block needs radar detection
  cacSeconds: number; // the longest listen before the radio transmits
  radarChannels: number[]; // the block's channels that must be listened to first
}

/** A channel an access point may use: enabled, and if "No IR", only because it listens for radar first. */
const usable = (c: Channel | undefined): c is Channel => Boolean(c && !c.disabled && (!c.noIr || c.radar));

/** Every channel and width the radio can use: each channel of the block usable, the primary listing the width. */
export function radioOptions(channels: Channel[], vhtCapab: string): RadioOption[] {
  const byNumber = new Map(channels.map((c) => [c.number, c]));
  const options: RadioOption[] = [];
  for (const c of channels) {
    if (!usable(c)) continue;
    for (const width of WIDTHS) {
      if (width === 160 && !supports160(vhtCapab)) continue;
      const { members, centre } = block(c.number, width);
      const all = members.map((n) => byNumber.get(n));
      if (!all.every(usable)) continue;
      if (!c.widths.has(IW_WIDTH[width](c.number, centre))) continue;
      const radarChannels = all.filter((m) => m!.radar).map((m) => m!.number);
      options.push({
        channel: c.number, width, dfs: radarChannels.length > 0, radarChannels,
        cacSeconds: Math.max(...all.map((m) => m!.cacMs)) / 1000,
      });
    }
  }
  return options;
}

export interface RadioSetting {
  channel: number;
  width: Width;
}

/** The radio's channel and width as its file says. */
export function configuredRadio(content: string): RadioSetting | undefined {
  const lines = content.split('\n');
  const first = sections(lines)[0];
  const value = (key: string) => lines.slice(first.start, first.end).find((l) => keyOf(l) === key)?.split('=')[1]?.trim();
  const channel = Number(value('channel'));
  if (!Number.isInteger(channel) || channel === 0) return undefined;
  const chwidth = value('vht_oper_chwidth');
  const ht40 = /\[HT40[+-]\]/.test(value('ht_capab') ?? '');
  const width: Width = chwidth === '2' ? 160 : chwidth === '1' ? 80 : ht40 ? 40 : 20;
  return { channel, width };
}

/** The radio's lines for `setting`, replacing those of the first section only (the radio's). */
export function setRadio(content: string, setting: RadioSetting): string {
  const { channel, width } = setting;
  const { centre } = block(channel, width);
  // The 40 MHz secondary is the other half of the channel's own 40 MHz pair (36+40, 44+48...),
  // whatever the total width: hostapd refuses any other pair (hw_features_common.c).
  const pair = block(channel, 40).centre;
  const lines = content.split('\n');
  const first = sections(lines)[0];
  const values: Record<string, string> = {
    channel: String(channel),
    vht_oper_chwidth: width === 160 ? '2' : width === 80 ? '1' : '0',
    vht_oper_centr_freq_seg0_idx: String(centre),
  };
  const side = width === 20 ? '' : channel < pair ? '[HT40+]' : '[HT40-]';
  const seen = new Set<string>();
  const out = lines.map((line, i) => {
    if (i < first.start || i >= first.end) return line;
    const key = keyOf(line);
    if (key && key in values) {
      seen.add(key);
      return `${key}=${values[key]}`;
    }
    if (key === 'ht_capab') {
      seen.add(key);
      return `ht_capab=${side}${line.substring(line.indexOf('=') + 1).trim().replace(/\[HT40[+-]\]/g, '')}`;
    }
    return line;
  });
  const missing = Object.keys(values).filter((key) => !seen.has(key)).map((key) => `${key}=${values[key]}`);
  if (!seen.has('ht_capab') && side) missing.push(`ht_capab=${side}`);
  // Missing lines go at the end of the radio's section, before the first bss= line.
  out.splice(first.end, 0, ...missing);
  return out.join('\n');
}

/** The channel and width the radio really uses, from `iw dev <iface> info`. */
export function liveRadio(iwInfo: string): RadioSetting | undefined {
  const m = /channel (\d+) \(\d+ MHz\), width: (\d+) MHz/.exec(iwInfo);
  if (!m) return undefined;
  const width = Number(m[2]);
  return (WIDTHS as readonly number[]).includes(width) ? { channel: Number(m[1]), width: width as Width } : undefined;
}

/** The phy of an interface, from `iw dev <iface> info` (`wiphy 1` -> `phy1`). */
export function phyOf(iwInfo: string): string | undefined {
  const m = /wiphy (\d+)/.exec(iwInfo);
  return m ? `phy${m[1]}` : undefined;
}

/** After a radar listen, iw lists the channel as `DFS state: available`. */
export function dfsAvailable(channelsText: string, channel: number): boolean {
  const lines = channelsText.split('\n');
  const at = lines.findIndex((l) => new RegExp(`\\[${channel}\\]`).test(l) && /MHz/.test(l));
  if (at < 0) return false;
  for (let i = at + 1; i < lines.length && !/^\s*\* /.test(lines[i]); i++) {
    if (/DFS state: available/.test(lines[i])) return true;
  }
  return false;
}
