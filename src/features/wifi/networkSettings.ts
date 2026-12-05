// src/features/wifi/networkSettings.ts
//
// Pure edits of one hostapd file for the per-network settings that are not the SSID or
// its security: whether the SSID is broadcast, whether its clients are isolated from
// each other, and which radios (bands) carry it. Text in, text out, like
// hostapdConfigText.ts.
//
// What a change costs hostapd (checked in hostapd 2.10's source, src/ap/hostapd.c and
// beacon.c): a reload (SIGHUP) runs hostapd_reload_bss -> ieee802_11_set_beacon, which
// hands both `hide_ssid` and `isolate` to the driver, so hiding a network or isolating
// its clients needs no restart. Adding or removing a BSS creates or deletes a virtual
// interface: that needs a restart.

import { keyOf, nextBssName, nextBssid, sections, sectionOfSsid, sectionValue } from './hostapdConfigText';

export type Band = '2.4' | '5';
export const BANDS: readonly Band[] = ['2.4', '5'];

/** The band of a radio file, from its `hw_mode` (`a` is 5 GHz; `b` and `g` are 2.4 GHz). */
export function radioBand(content: string): Band | undefined {
  const lines = content.split('\n');
  const mode = sectionValue(lines, sections(lines)[0], 'hw_mode');
  if (mode === 'a') return '5';
  if (mode === 'g' || mode === 'b') return '2.4';
  return undefined;
}

export interface NetworkFlags {
  hidden?: boolean;
  isolated?: boolean;
}

const FLAG_KEYS: Record<keyof NetworkFlags, string> = { hidden: 'ignore_broadcast_ssid', isolated: 'ap_isolate' };

/**
 * Sets the given flags in the section of `ssid`: `key=1` when on, `key=0` when off. Each
 * `bss=` section starts from hostapd's defaults (both off), so 0 and no line mean the
 * same; the explicit 0 records that the choice was made.
 */
export function setNetworkFlags(content: string, ssid: string, flags: NetworkFlags): string {
  const lines = content.split('\n');
  const target = sectionOfSsid(lines, ssid);
  if (!target) throw new Error(`Network ${ssid} not found`);
  const wanted = (Object.keys(FLAG_KEYS) as (keyof NetworkFlags)[])
    .filter((flag) => flags[flag] !== undefined)
    .map((flag) => [FLAG_KEYS[flag], flags[flag] ? '1' : '0'] as const);
  const values = new Map(wanted);
  const present = new Set(lines.slice(target.start, target.end).map(keyOf).filter((k) => k && values.has(k)));
  const out: string[] = [];
  lines.forEach((line, i) => {
    const inTarget = i >= target.start && i < target.end;
    const key = keyOf(line) ?? '';
    // A line already there keeps its place; only its value changes.
    if (inTarget && values.has(key)) {
      if (!out.some((l, j) => j >= target.start && keyOf(l) === key)) out.push(`${key}=${values.get(key)}`);
      return;
    }
    out.push(line);
    // A new one goes right after the ssid line, where a reader looks for what the network is.
    if (inTarget && key === 'ssid') out.push(...wanted.filter(([k]) => !present.has(k)).map(([k, v]) => `${k}=${v}`));
  });
  return out.join('\n');
}

/**
 * The keys of a BSS section that belong to the radio or to that one interface: never
 * copied when the network is added to another radio, which numbers its own (nextBssid).
 * `no_probe_resp_if_seen_on` names an interface of the OTHER radio (band steering, set on
 * the 2.4 GHz sections only): copied, it would point a radio at itself.
 */
const RADIO_ONLY_KEYS = new Set(['bss', 'bssid', 'interface', 'driver', 'no_probe_resp_if_seen_on']);

/** The interface of `ssid`'s BSS in this file: its `bss=` name, or the radio's own for a main network. */
export function bssInterface(content: string, ssid: string): string | undefined {
  const lines = content.split('\n');
  const target = sectionOfSsid(lines, ssid);
  if (!target) return undefined;
  return sectionValue(lines, target, target.primary ? 'interface' : 'bss');
}

/** Removes every `no_probe_resp_if_seen_on=<iface>` line: the interface it steers to is gone. */
export function dropSteeringTo(content: string, iface: string): string {
  return content.split('\n')
    .filter((line) => !(keyOf(line) === 'no_probe_resp_if_seen_on' && line.substring(line.indexOf('=') + 1).trim() === iface))
    .join('\n');
}

/** The settings of `ssid`'s section, in file order, without what belongs to its radio. */
export function networkSection(content: string, ssid: string): string[] {
  const lines = content.split('\n');
  const target = sectionOfSsid(lines, ssid);
  if (!target) throw new Error(`Network ${ssid} not found`);
  if (target.primary) throw new Error(`${ssid} is a radio's main network: its section holds the radio's settings`);
  return lines.slice(target.start, target.end)
    .filter((line) => keyOf(line) !== undefined && !RADIO_ONLY_KEYS.has(keyOf(line)!))
    .map((line) => line.trim());
}

/** Appends `settings` (from networkSection) as a new BSS of this radio. */
export function appendNetwork(content: string, settings: string[]): string {
  const lines = content.replace(/\n+$/, '').split('\n');
  return [...lines, '', `bss=${nextBssName(lines)}`, `bssid=${nextBssid(lines)}`, ...settings].join('\n') + '\n';
}
