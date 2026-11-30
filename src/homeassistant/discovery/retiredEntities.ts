// src/homeassistant/discovery/retiredEntities.ts
//
// Withdraw the discovery configs of entities the agent no longer declares.
//
// Since 2026-11-30 the controls that act on the host (service restarts, VM power, the
// hostapd reload, the guest VPN switch, the UPS battery test) are admin-only Home Assistant
// actions (features/admin/adminHostHandlers.ts), and the broker denies their command topics
// to Home Assistant. Their MQTT buttons and switch would stay in Home Assistant doing
// nothing, without an error: a control that cannot fail. The features stop declaring them,
// and this removes the configs they retained on the broker.
//
// Home Assistant removes an MQTT-discovered entity when its config topic receives an empty
// payload (MQTT discovery docs, "Removing ..."); sent retained, it also deletes the retained
// config, so the entity does not come back with the next replay. The sweep reads the
// device's retained configs back from the broker instead of rebuilding topics: it finds
// every VM's buttons whatever the VM is called, and works whichever features are enabled
// (the UPS feature is off in production, yet its button is still retained).

import { MqttClient as MqttClientInterface } from '../../core/types';
import logger from '../../utils/logger';

/** Retired entities: discovery component and unique_id, the device identifier removed. */
const RETIRED: ReadonlyArray<{ component: string; uniqueId: RegExp }> = [
  { component: 'button', uniqueId: /^service_[a-z0-9_]+_restart$/ },
  { component: 'button', uniqueId: /^vm_manager_[A-Za-z0-9_-]+_(start|stop|restart)$/ },
  { component: 'button', uniqueId: /^hostapd_manager_reload_hostapd_btn$/ },
  { component: 'button', uniqueId: /^ups_monitor_battery_test$/ },
  { component: 'switch', uniqueId: /^guest_vpn_switch$/ },
];

/** True when the retained config `payload` on `topic` is one of this device's retired entities. */
export function isRetiredConfig(deviceId: string, topic: string, payload: string): boolean {
  const parts = topic.split('/');
  if (parts.length !== 5 || parts[0] !== 'homeassistant' || parts[2] !== deviceId || parts[4] !== 'config') return false;
  if (!payload) return false; // already removed
  let uniqueId: unknown;
  try {
    uniqueId = (JSON.parse(payload) as { unique_id?: unknown }).unique_id;
  } catch {
    return false;
  }
  if (typeof uniqueId !== 'string' || !uniqueId.startsWith(`${deviceId}_`)) return false;
  const rest = uniqueId.slice(deviceId.length + 1);
  return RETIRED.some((r) => r.component === parts[1] && r.uniqueId.test(rest));
}

/** Watches the device's retained discovery configs and empties those of retired entities. */
export class RetiredEntitySweeper {
  constructor(private readonly mqttClient: MqttClientInterface, private readonly deviceId: string) {
    this.mqttClient.on('message', (topic: string, payload: Buffer) => {
      if (!isRetiredConfig(this.deviceId, topic, payload.toString())) return;
      logger.info(`Withdrawing retired Home Assistant entity: ${topic}`);
      this.mqttClient.publish(topic, '', { retain: true, qos: 1 })
        .catch((error: unknown) => logger.error(`Could not withdraw ${topic}:`, error));
    });
  }

  /** Subscribing makes the broker replay every retained config of the device. */
  async subscribe(): Promise<void> {
    await this.mqttClient.subscribe(`homeassistant/+/${this.deviceId}/+/config`, { qos: 1 });
  }
}
