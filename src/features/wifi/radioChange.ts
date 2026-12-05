// src/features/wifi/radioChange.ts
//
// Moves the 5 GHz radio to another channel or width, and proves it got there.
//
// One hostapd process runs both radios (hostapd.service starts it with both files), so
// a radio file hostapd cannot use takes the 2.4 GHz network down with it, and stays the
// file of the next boot. A change therefore counts only when the radio is seen on the
// requested channel and width (`iw dev <iface> info`), and, on a radar channel, once
// its listen is over (`iw phy <phy> channels`: DFS state available). Otherwise the
// previous file is written back and hostapd restarted on it.
//
// The 2.4 GHz radio is never changed here: channel 6 at 20 MHz keeps clear of the
// Zigbee (25) and Thread (21) channels.

import { ApplyResult } from './hostapdService';
import { keyOf, sections } from './hostapdConfigText';
import { radioBand } from './networkSettings';
import {
  RadioOption, RadioSetting, Width, WIDTHS, configuredRadio, dfsAvailable, liveRadio, parseChannels, phyOf, radioOptions, setRadio,
} from './radioChannels';
import { RadioRequest, WifiFailure, WifiResult } from './wifiChanges';

export interface RadioHost {
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  restart(): Promise<ApplyResult>;
  /** `iw` with these arguments; its standard output. */
  iw(args: string[]): Promise<string>;
  sleep(ms: number): Promise<void>;
  report(message: string): Promise<void>;
}

/** How long hostapd gets to bring a radio up, on top of its radar listen. */
export const BRING_UP_MS = 30_000;
const POLL_MS = 2_000;

/** The radio's first-section value of `key`. */
function radioValue(content: string, key: string): string | undefined {
  const lines = content.split('\n');
  const first = sections(lines)[0];
  const line = lines.slice(first.start, first.end).find((l) => keyOf(l) === key);
  return line?.substring(line.indexOf('=') + 1).trim();
}

export interface RadioState {
  band: '5';
  iface: string;
  live?: RadioSetting;
  configured?: RadioSetting;
  options: RadioOption[];
}

/** What the 5 GHz radio does now, and what it could do: read from the hardware, never assumed. */
export async function readRadio(host: RadioHost, path: string): Promise<RadioState | undefined> {
  const content = await host.read(path);
  if (radioBand(content) !== '5') return undefined;
  const iface = radioValue(content, 'interface');
  if (!iface) return undefined;
  const info = await host.iw(['dev', iface, 'info']);
  const phy = phyOf(info);
  const options = phy ? radioOptions(parseChannels(await host.iw(['phy', phy, 'channels'])), radioValue(content, 'vht_capab') ?? '') : [];
  return { band: '5', iface, live: liveRadio(info), configured: configuredRadio(content), options };
}

/**
 * The radio entity's attributes: the width it runs, what its file says, and every
 * `<channel>/<width>` it can take, those behind a radar listen apart.
 */
export function radioAttributes(radio: RadioState): Record<string, unknown> {
  const setting = (s?: RadioSetting) => (s ? `${s.channel}/${s.width}` : null);
  return {
    band: radio.band, interface: radio.iface,
    width: radio.live?.width ?? null,
    setting: setting(radio.live), configured: setting(radio.configured),
    options: radio.options.map((o) => setting(o)),
    radar: radio.options.filter((o) => o.dfs).map((o) => setting(o)),
    radar_listen_s: Math.max(0, ...radio.options.map((o) => o.cacSeconds)),
  };
}

/** Waits until the radio runs `setting` (past its radar listen); why not, when it never does. */
async function reach(host: RadioHost, iface: string, setting: RadioSetting, radar: number[], budgetMs: number): Promise<string | null> {
  let seen = 'no channel';
  for (let waited = 0; waited <= budgetMs; waited += POLL_MS) {
    const info = await host.iw(['dev', iface, 'info']).catch((e: Error) => `error: ${e.message}`);
    const live = liveRadio(info);
    seen = live ? `channel ${live.channel} at ${live.width} MHz` : 'no channel';
    if (live && live.channel === setting.channel && live.width === setting.width) {
      const phy = phyOf(info);
      if (radar.length === 0) return null;
      // Every radar channel of the block, not only the primary: at 160 MHz on 36 the radar
      // channels are 52-64, and 36 itself never shows a DFS state.
      const channels = phy ? await host.iw(['phy', phy, 'channels']).catch(() => '') : '';
      if (radar.every((c) => dfsAvailable(channels, c))) return null;
      seen = `channel ${live.channel}, radar listen not over`;
    }
    await host.sleep(POLL_MS);
  }
  return seen;
}

const refused = (failed: WifiFailure, detail?: string): WifiResult =>
  ({ ok: false, action: 'radio', ssid: '', failed, ...(detail !== undefined && { detail }) });

/** Moves the radio of `request.band` to its channel and width, or leaves it as it was. */
export async function changeRadio(host: RadioHost, paths: string[], request: RadioRequest): Promise<WifiResult> {
  if (request.band !== '5') return refused('band-locked', request.band);
  if (!(WIDTHS as readonly number[]).includes(request.width)) return refused('invalid', 'width');
  const setting: RadioSetting = { channel: request.channel, width: request.width as Width };

  let path: string | undefined;
  for (const p of paths) if (radioBand(await host.read(p)) === '5') path = p;
  if (!path) return refused('no-config', '5');
  const before = await host.read(path);
  const state = await readRadio(host, path);
  if (!state) return refused('no-config', '5');
  const option = state.options.find((o) => o.channel === setting.channel && o.width === setting.width);
  if (!option) return refused('invalid', 'channel');
  const previous = state.configured;
  if (previous && previous.channel === setting.channel && previous.width === setting.width) return refused('no-change');

  // From the first write on, any failure ends in the previous file being put back.
  let missed: string | null;
  try {
    await host.write(path, setRadio(before, setting));
    await host.report(`5 GHz radio: channel ${setting.channel} at ${setting.width} MHz, restarting hostapd...`);
    const restarted = await host.restart();
    missed = restarted.ok
      ? await reach(host, state.iface, setting, option.radarChannels, BRING_UP_MS + option.cacSeconds * 1000)
      : restarted.detail;
  } catch (error: any) {
    missed = String(error?.message ?? error);
  }
  if (missed === null) {
    await host.report(`5 GHz radio: on channel ${setting.channel} at ${setting.width} MHz`);
    return { ok: true, action: 'radio', ssid: '', applied: 'restart' };
  }

  // Not reached: the previous file goes back, so this boot and the next keep a working Wi-Fi.
  await host.report(`5 GHz radio did not reach channel ${setting.channel} (${missed}): restoring the previous settings...`);
  const old = previous ?? setting;
  const oldOption = state.options.find((o) => o.channel === old.channel && o.width === old.width);
  let backMissed: string | null;
  try {
    await host.write(path, before);
    const back = await host.restart();
    backMissed = back.ok
      ? await reach(host, state.iface, old, oldOption?.radarChannels ?? [], BRING_UP_MS + (oldOption?.cacSeconds ?? 0) * 1000)
      : back.detail;
  } catch (error: any) {
    backMissed = String(error?.message ?? error);
  }
  const rolledBack = backMissed === null;
  await host.report(rolledBack
    ? `5 GHz radio: previous settings restored (channel ${old.channel} at ${old.width} MHz)`
    : `5 GHz radio: previous settings NOT running (${backMissed})`);
  return { ok: false, action: 'radio', ssid: '', failed: 'apply', detail: missed, rolledBack };
}
