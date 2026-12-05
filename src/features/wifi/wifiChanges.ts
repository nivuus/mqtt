// src/features/wifi/wifiChanges.ts
//
// What a change to the Wi-Fi networks answers, whichever channel asked for it: the
// MQTT form entities or the admin WebSocket actions (HostapdManager runs both). The
// result carries codes, never a sentence: the caller words them in its own language.
// It never carries a passphrase.

import { ApplyMode } from './hostapdService';
import { Band } from './networkSettings';

export type WifiAction = 'create' | 'update' | 'delete' | 'radio';

export type WifiFailure =
  | 'invalid'          // `detail`: the NetworkProblem, or the request field that is malformed
  | 'unknown-network'  // no network has this SSID
  | 'exists'           // another network already has this SSID
  | 'unknown-bridge'   // `detail`: the bridge no hostapd file names
  | 'no-config'        // the feature has no hostapd file configured
  | 'primary'          // a radio's main network cannot be deleted, nor leave its radio
  | 'band-locked'      // `detail`: the band whose radio settings are not changed from here (2.4)
  | 'no-change'        // an update that changes nothing
  | 'write'            // the files could not be written; `detail`: the host's message
  | 'apply';           // saved, but hostapd did not take it; `detail`: systemd's message, or
                       // for the radio what it did instead (`rolledBack` says if the old file is back)

export interface WifiResult {
  ok: boolean;
  action: WifiAction;
  /** The network the request named (for an update, its SSID before the change). */
  ssid: string;
  failed?: WifiFailure;
  detail?: string;
  /** How hostapd was made to use the change, when it was. */
  applied?: ApplyMode;
  /** A radio change that hostapd did not reach: whether the previous settings were restored. */
  rolledBack?: boolean;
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
  /** The SSID is not broadcast. */
  hidden?: boolean;
  /** The network's clients cannot reach each other over the air (ap_isolate). */
  isolated?: boolean;
  /** The radios that carry the network; a radio's main network keeps its radio. */
  bands?: Band[];
}

/** A channel and width for a band's radio. Only the 5 GHz radio is changed from here. */
export interface RadioRequest {
  band: string;
  channel: number;
  width: number;
}
