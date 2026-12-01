// src/homeassistant/discovery/disabledFeatures.ts
//
// Withdraw the retained discovery configs of features switched off in the
// configuration. A feature that is not enabled never runs, so nothing would
// ever withdraw what it declared while it was on: each of its entities came
// back at every Home Assistant restart, stuck `unavailable` with the last
// value it ever had (the UPS sensors once `ups_monitor` was disabled on
// 2026-11-11, after the UPS was unplugged).
//
// The broker replays the device's retained configs at subscription, before
// any feature has published anything, so the sweep runs after
// Agent.restartFeatures(). A config is withdrawn when:
// - nothing published it on this connection, and
// - its id is `<device>_<feature>_...` for a feature the agent knows and the
//   configuration does not enable.
//
// Deliberately NOT withdrawn: a config an ENABLED feature did not declare at
// start. NetworkStats lists only interfaces holding an address, SmartStatus
// only the disks present, and both declare at start only: a fallback WAN
// (ppp0, USB tethering), a DHCP interface before its lease, a hot-plugged
// disk are absent at start in their normal state. Emptying a config makes
// Home Assistant delete the entity and its registry entry (customisations
// included), and nothing would declare it again before the next reconnection.
// Whether hot-plug hardware should be deleted or left `unavailable` is the
// owner's call, made per feature, not here. Ids that carry no feature name
// (GPU, motherboard sensors, service status...) are never withdrawn either.

import { MqttClient as MqttClientInterface } from '../../core/types';
import logger from '../../utils/logger';

export interface SweepInput {
  /** Every feature name the agent knows (Agent's availableFeatures). */
  knownFeatures: readonly string[];
  /** Features enabled in the configuration. */
  enabledFeatures: readonly string[];
}

/** This device's discovery config topics: homeassistant/<component>/<deviceId>/<objectId>/config. */
function objectIdOf(deviceId: string, topic: string): string | undefined {
  const parts = topic.split('/');
  if (parts.length !== 5 || parts[0] !== 'homeassistant' || parts[2] !== deviceId || parts[4] !== 'config') return undefined;
  return parts[3];
}

/** The feature whose ids start with `<deviceId>_<feature>_`, the longest such name. */
export function ownerOf(deviceId: string, objectId: string, knownFeatures: readonly string[]): string | undefined {
  let owner: string | undefined;
  for (const name of knownFeatures) {
    if (objectId.startsWith(`${deviceId}_${name}_`) && (!owner || name.length > owner.length)) owner = name;
  }
  return owner;
}

export class DisabledFeatureSweeper {
  /** Configs the broker replayed as retained on the current connection, non-empty. */
  private readonly retained = new Set<string>();
  /**
   * Configs published with a payload on the current connection: the agent's
   * own alert and event sensors go out in onConnected, before any start.
   */
  private readonly declared = new Set<string>();
  private connection = 0;
  private cycleConnection = -1;

  constructor(private readonly mqttClient: MqttClientInterface, private readonly deviceId: string) {
    this.mqttClient.on('connect', () => {
      this.connection++;
      this.retained.clear();
      this.declared.clear();
    });
    this.mqttClient.on('message', (topic: string, payload: Buffer, packet?: { retain?: boolean }) => {
      if (objectIdOf(this.deviceId, topic) === undefined) return;
      if (payload.length === 0) this.retained.delete(topic);
      else if (packet?.retain) this.retained.add(topic);
    });
    this.mqttClient.on('retainedPublish', (topic: string, message: string | Buffer) => {
      if (objectIdOf(this.deviceId, topic) === undefined) return;
      if (message.length === 0) {
        this.declared.delete(topic);
        this.retained.delete(topic);
      } else {
        this.declared.add(topic);
      }
    });
  }

  /** A full start begins; the sweep after it is void if the connection changes meanwhile. */
  public beginCycle(): void {
    this.cycleConnection = this.connection;
  }

  /** The retained configs of features the configuration does not enable. */
  public toWithdraw(input: SweepInput): string[] {
    const enabled = new Set(input.enabledFeatures);
    const withdraw: string[] = [];
    for (const topic of this.retained) {
      if (this.declared.has(topic)) continue;
      const owner = ownerOf(this.deviceId, objectIdOf(this.deviceId, topic)!, input.knownFeatures);
      if (owner && !enabled.has(owner)) {
        withdraw.push(topic);
        logger.info(`Withdrawing ${topic}: feature ${owner} is not enabled`);
      }
    }
    return withdraw.sort();
  }

  /** After a full start: empty the retained configs of features that are not enabled. */
  public async sweep(input: SweepInput): Promise<void> {
    if (this.cycleConnection !== this.connection || !this.mqttClient.connected) {
      logger.info('Skipping the disabled-feature discovery sweep: the broker connection changed during the start');
      return;
    }
    for (const topic of this.toWithdraw(input)) {
      try {
        await this.mqttClient.publish(topic, '', { retain: true, qos: 1 });
      } catch (error) {
        logger.error(`Could not withdraw ${topic}:`, error);
      }
    }
  }
}
