// src/features/wifi/networkUpdate.ts
//
// What a change to one network does to every radio file, computed before anything is
// written: the new text of each file that changes, and whether hostapd can take it with
// a reload or needs a restart. Pure: the files' texts in, a plan or a refusal out.

import { NetworkConfig, parseNetworkConfig, removeNetwork, updateNetwork } from './hostapdConfigText';
import { NetworkProblem, SecurityType, networkConfigProblem, networkProblemText } from './securityProfiles';
import { ApplyMode } from './hostapdService';
import {
  Band, BANDS, appendNetwork, bssInterface, dropSteeringTo, networkSection, radioBand, setNetworkFlags,
} from './networkSettings';
import { NetworkChanges, WifiFailure } from './wifiChanges';

/** What hostapd reads of a network in one file. */
const READ_BACK = ['ssid', 'password', 'securityType', 'hidden', 'isolated', 'bridge'] as const;

export interface RadioFile {
  path: string;
  content: string;
}

export type NetworkPlan =
  | { ok: true; ssid: string; contents: Map<string, string>; mode: ApplyMode }
  | { ok: false; failed: WifiFailure; detail?: string };

/** The bands a network is on, from the radio files that carry it. */
export function bandsOf(network: Pick<NetworkConfig, 'configFiles'>, files: RadioFile[]): Band[] {
  return BANDS.filter((band) => files.some((f) => network.configFiles.includes(f.path) && radioBand(f.content) === band));
}

/**
 * Plans `changes` to `network`. `taken` tells whether another network already has an SSID.
 * An empty passphrase keeps the stored one: no channel ever shows it.
 */
export function planNetworkUpdate(
  files: RadioFile[], network: NetworkConfig, changes: NetworkChanges, taken: (ssid: string) => boolean,
): NetworkPlan {
  const ssid = changes.ssid ?? network.ssid;
  const password = changes.password || network.password;
  const securityType = (changes.securityType ?? network.securityType) as SecurityType;
  const problem = networkConfigProblem(ssid, password, securityType);
  if (problem) return { ok: false, failed: 'invalid', detail: problem };
  if (ssid !== network.ssid && taken(ssid)) return { ok: false, failed: 'exists' };

  const current = bandsOf(network, files);
  const wanted = changes.bands ? BANDS.filter((b) => changes.bands!.includes(b)) : current;
  if (changes.bands && (wanted.length === 0 || wanted.length !== new Set(changes.bands).size)) {
    return { ok: false, failed: 'invalid', detail: 'bands' };
  }
  if (wanted.some((band) => !files.some((f) => radioBand(f.content) === band))) {
    return { ok: false, failed: 'invalid', detail: 'bands' };
  }
  const moves = wanted.join() !== current.join();
  if (moves && network.isPrimary) return { ok: false, failed: 'primary' };

  const flags = { hidden: changes.hidden, isolated: changes.isolated };
  const updated = new Map<string, string>();
  // Files whose BSS list or steering changed: they change whatever the network reads like.
  const structural = new Set<string>();
  // The security lines are rewritten only when the name, password or security changes: the
  // profile writes its full set of keys (WPA2/WPA3 adds sae_password), so rewriting them for
  // a flag would change lines nobody asked to change.
  const identity = ssid !== network.ssid || password !== network.password || securityType !== network.securityType;
  for (const f of files.filter((x) => network.configFiles.includes(x.path))) {
    let text = identity ? updateNetwork(f.content, network.ssid, ssid, password, securityType) : f.content;
    if (flags.hidden !== undefined || flags.isolated !== undefined) text = setNetworkFlags(text, ssid, flags);
    updated.set(f.path, text);
  }
  if (moves) {
    const source = [...updated.values()][0];
    const settings = networkSection(source, ssid);
    const removed: string[] = [];
    for (const f of files) {
      const band = radioBand(f.content);
      const has = network.configFiles.includes(f.path);
      if (band && wanted.includes(band) && !has) {
        updated.set(f.path, appendNetwork(f.content, settings));
        structural.add(f.path);
      }
      if (band && !wanted.includes(band) && has) {
        structural.add(f.path);
        const iface = bssInterface(updated.get(f.path)!, ssid);
        if (iface) removed.push(iface);
        updated.set(f.path, removeNetwork(updated.get(f.path)!, ssid));
      }
    }
    // Band steering that names a removed interface goes with it (2.4 GHz sections name the 5 GHz BSS).
    for (const f of files) {
      let text = updated.get(f.path) ?? f.content;
      for (const iface of removed) text = dropSteeringTo(text, iface);
      if (text !== (updated.get(f.path) ?? f.content)) {
        updated.set(f.path, text);
        structural.add(f.path);
      }
    }
  }
  // A file changes when hostapd would read the network differently, not when a line moved.
  const contents = new Map([...updated].filter(([path, text]) => {
    if (structural.has(path)) return true;
    const before = parseNetworkConfig(files.find((f) => f.path === path)!.content, path).get(network.ssid);
    const now = parseNetworkConfig(text, path).get(ssid);
    return !before || !now || READ_BACK.some((key) => before[key] !== now[key]);
  }));
  if (contents.size === 0) return { ok: false, failed: 'no-change' };
  return { ok: true, ssid, contents, mode: moves ? 'restart' : 'reload' };
}

/** The English report of a refused plan, for the last-action sensor. */
export function planRefusalText(plan: Extract<NetworkPlan, { ok: false }>, ssid: string, securityType: string): string {
  switch (plan.failed) {
    case 'invalid':
      return plan.detail === 'bands'
        ? 'Validation error: a network needs at least one band, each on a radio this server has'
        : `Validation error: ${networkProblemText(plan.detail as NetworkProblem, securityType as SecurityType)}`;
    case 'exists': return 'Error: another network already has that SSID';
    case 'primary': return `Error: ${ssid} is a radio's main network and stays on its radio`;
    case 'no-change': return `No changes to apply for ${ssid}`;
    default: return `Error: ${plan.failed}`;
  }
}
