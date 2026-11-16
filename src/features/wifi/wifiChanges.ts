// src/features/wifi/wifiChanges.ts
//
// What a change to the Wi-Fi networks answers, whichever channel asked for it: the
// MQTT form entities or the admin WebSocket actions (HostapdManager runs both). The
// result carries codes, never a sentence: the caller words them in its own language.
// It never carries a passphrase.

import { ApplyMode } from './hostapdService';

export type WifiAction = 'create' | 'update' | 'delete';

export type WifiFailure =
  | 'invalid'          // `detail`: the NetworkProblem, or the request field that is malformed
  | 'unknown-network'  // no network has this SSID
  | 'exists'           // another network already has this SSID
  | 'unknown-bridge'   // `detail`: the bridge no hostapd file names
  | 'no-config'        // the feature has no hostapd file configured
  | 'primary'          // a radio's main network cannot be deleted
  | 'no-change'        // an update that changes nothing
  | 'write'            // the files could not be written; `detail`: the host's message
  | 'apply';           // saved, but hostapd did not take it; `detail`: systemd's message

export interface WifiResult {
  ok: boolean;
  action: WifiAction;
  /** The network the request named (for an update, its SSID before the change). */
  ssid: string;
  failed?: WifiFailure;
  detail?: string;
  /** How hostapd was made to use the change, when it was. */
  applied?: ApplyMode;
}

export interface NewNetworkRequest {
  ssid: string;
  password: string;
  securityType: string;
  /** Empty: the bridge no radio's main network uses. */
  bridge?: string;
}

export interface NetworkChanges {
  ssid?: string;
  /** Empty or absent: keep the stored passphrase. */
  password?: string;
  securityType?: string;
}
