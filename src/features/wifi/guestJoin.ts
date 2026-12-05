// src/features/wifi/guestJoin.ts
//
// What a guest needs to join the guest network, derived from the hostapd files.
// Only the guest bridge's network is ever described here: the main network's
// passphrase must not leave the host.

import { BssConfig } from './hostapdConfigText';

export interface GuestJoin {
  ssid: string;
  password: string;
  security: 'WPA' | 'nopass'; // the values of the Wi-Fi QR code's `T:` field
  hidden: boolean;
}

export type GuestJoinResult =
  | { ok: true; join: GuestJoin }
  | { ok: false; reason: 'none' | 'ambiguous' };

function toJoin(network: BssConfig): GuestJoin {
  const open = network.securityType === 'Open';
  return {
    ssid: network.ssid,
    password: open ? '' : network.password,
    security: open ? 'nopass' : 'WPA',
    hidden: network.hidden,
  };
}

/**
 * The join data of the one network on `guestBridge`, from every BSS of every file (never
 * merged by SSID). Ambiguous, so nothing to show, when the guest BSSes disagree (two SSIDs,
 * or one SSID with different secrets) or when the guest SSID is also served on another
 * bridge: that BSS may carry a different passphrase, e.g. the main network's.
 */
export function guestJoinInfo(bsses: Iterable<BssConfig>, guestBridge: string): GuestJoinResult {
  const all = [...bsses];
  const guests = all.filter((b) => b.bridge === guestBridge).map(toJoin);
  if (guests.length === 0) return { ok: false, reason: 'none' };
  const [first, ...others] = guests;
  const same = (a: GuestJoin, b: GuestJoin) =>
    a.ssid === b.ssid && a.password === b.password && a.security === b.security && a.hidden === b.hidden;
  if (!others.every((j) => same(first, j))) return { ok: false, reason: 'ambiguous' };
  if (all.some((b) => b.ssid === first.ssid && b.bridge !== guestBridge)) return { ok: false, reason: 'ambiguous' };
  return { ok: true, join: first };
}
