// src/features/network/DhcpReservationsFeature.ts

import { BaseFeature } from '../../core/BaseFeature';
import { ActionResult } from '../../core/actionResult';
import { MqttClient } from '../../core/types';
import logger from '../../utils/logger';
import { createHostDeps } from './dhcpHostDeps';
import { DhcpReservationStore } from './dhcpReservations';

const STATE_TOPIC = (feature: string) => `${feature}/list/state`;
const ATTRIBUTES_TOPIC = (feature: string) => `${feature}/list/attributes`;

/**
 * DHCP reservations of the LAN bridges, kept in dnsmasq's hosts directory by the store.
 * One sensor: its state is the number of reservations, its attributes are the whole
 * snapshot (reservations, legacy lines, stale bridges, whether the directory is configured,
 * foreign files). The changes arrive over the admin WebSocket (adminWebSocketHandlers.ts),
 * never over an MQTT command topic: Home Assistant is one broker client for all its users.
 */
export class DhcpReservations extends BaseFeature {
  private readonly store: DhcpReservationStore;

  /** `store` is for tests, which give it a hosts directory of their own. */
  constructor(mqttClient: MqttClient, featureName: string = 'dhcp_reservations', store?: DhcpReservationStore) {
    super(mqttClient, featureName);
    this.store = store ?? new DhcpReservationStore(createHostDeps());
  }

  protected async publishDiscovery(): Promise<void> {
    await this.publishEntityDiscovery('sensor', 'list', {
      name: 'DHCP Reservations',
      state_topic: STATE_TOPIC(this.featureName),
      json_attributes_topic: ATTRIBUTES_TOPIC(this.featureName),
      icon: 'mdi:ip-network',
      entity_category: 'diagnostic' as 'diagnostic',
    });
  }

  protected async update(): Promise<void> {
    await this.publishSnapshot();
  }

  /**
   * Reads the host and publishes it. A failed read (hosts directory missing, a file
   * unreadable) is logged and nothing is published: the last retained state stays,
   * rather than an empty list that would read as "no reservations".
   * Returns whether it published.
   */
  private async publishSnapshot(): Promise<boolean> {
    let snapshot;
    try {
      snapshot = await this.store.snapshot();
    } catch (error) {
      logger.error(`[${this.featureName}] Cannot read the DHCP reservations: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    await this.publishState(STATE_TOPIC(this.featureName), snapshot.reservations.length, true);
    await this.publishAttributes(ATTRIBUTES_TOPIC(this.featureName), snapshot, true);
    return true;
  }

  reserve(params: Record<string, unknown>): Promise<ActionResult> {
    return this.changed(this.store.reserve(params));
  }

  release(params: Record<string, unknown>): Promise<ActionResult> {
    return this.changed(this.store.release(params));
  }

  /** The sensor follows a change that took effect; a refused one changed nothing. */
  private async changed(change: Promise<ActionResult>): Promise<ActionResult> {
    const result = await change;
    if (result.ok) await this.publishSnapshot();
    return result;
  }
}
