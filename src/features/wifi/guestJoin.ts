// src/features/wifi/guestJoin.ts
//
// What a guest needs to join the guest network, derived from the hostapd files.
// Only the guest bridge's network is ever described here: the main network's
// passphrase must not leave the host.

import { NetworkConfig } from './hostapdConfigText';

export interface GuestJoin {
  ssid: string;
  password: string;
  security: 'WPA' | 'nopass'; // the values of the Wi-Fi QR code's `T:` field
  hidden: boolean;
}

export type GuestJoinResult =
  | { ok: true; join: GuestJoin }
  | { ok: false; reason: 'none' | 'ambiguous' };

function toJoin(network: NetworkConfig): GuestJoin {
  const open = network.securityType === 'Open';
  return {
    ssid: network.ssid,
    password: open ? '' : network.password,
    security: open ? 'nopass' : 'WPA',
    hidden: network.hidden,
  };
}

/**
 * The join data of the one network on `guestBridge`. The same network on several radios is
 * one network; two different ones leave no way to tell which the tablet should show.
 */
export function guestJoinInfo(networks: Iterable<NetworkConfig>, guestBridge: string): GuestJoinResult {
  const joins = [...networks].filter((n) => n.bridge === guestBridge).map(toJoin);
  if (joins.length === 0) return { ok: false, reason: 'none' };
  const [first, ...others] = joins;
  const same = (a: GuestJoin, b: GuestJoin) =>
    a.ssid === b.ssid && a.password === b.password && a.security === b.security && a.hidden === b.hidden;
  return others.every((j) => same(first, j)) ? { ok: true, join: first } : { ok: false, reason: 'ambiguous' };
}
