// src/core/BaseFeature.ts

import { MqttClient, AgentConfig, FeatureConfig, HaDiscoveryPayload, DeviceInfo } from './types';
import { getConfigManager } from '../config';
import logger from '../utils/logger';
import { discoveryTopic, toTopicSegment } from '../homeassistant/discovery/discoveryTopic';
import type { IPublishPacket } from 'mqtt';

/**
 * Abstract base class for all features.
 * Handles common tasks like HA discovery, MQTT publishing, and scheduling updates.
 */

/** Reads the JSON payload of publishTextState(). */
export const TEXT_VALUE_TEMPLATE = '{{ value_json.value }}';
export abstract class BaseFeature {
  protected readonly mqttClient: MqttClient;
  protected readonly agentConfig: AgentConfig;
  private _featureName: string; // Renamed to avoid conflict with getter
  protected readonly featureConfig: FeatureConfig;
  protected readonly deviceInfo: DeviceInfo;
  protected readonly baseTopic: string;
  protected readonly availabilityTopic: string;
  protected readonly payloadAvailable: string = 'online';
  protected readonly payloadNotAvailable: string = 'offline';

  private updateIntervalId?: NodeJS.Timeout;
  // MQTT message listeners this feature registered, removed on stop(). A
  // feature restarts on every broker reconnection and every Home Assistant
  // birth message: a listener left behind would run each command once more.
  private messageListeners: Array<(...args: any[]) => void> = [];

  constructor(
    mqttClient: MqttClient,
    featureName: string,
  ) {
    this.mqttClient = mqttClient;
    this.agentConfig = getConfigManager().config; // Use the singleton instance
    this._featureName = featureName;
    this.featureConfig = this.agentConfig.features[this._featureName] || { enabled: false };
    this.deviceInfo = this.agentConfig.device_info;
    this.baseTopic = `${this.agentConfig.mqtt.base_topic}/${this.deviceInfo.identifiers[0]}`; // Unique base per agent instance
    this.availabilityTopic = `${this.baseTopic}/status`;
  }

  /**
   * Initializes the feature:
   * - Publishes HA discovery messages.
   * - Sets up periodic updates.
   * - Calls the feature-specific setup.
   */
  public get featureName(): string {
    return this._featureName;
  }

  public async start(): Promise<void> {
    if (!this.featureConfig.enabled) {
      logger.debug(`Feature ${this._featureName} is disabled.`);
      return;
    }

    // Idempotence guard: stop first if already running to prevent duplicate timers/watchers
    if (this.updateIntervalId) {
      await this.stop();
    }

    try {
      await this.publishDiscovery();
      await this.setup(); // Feature-specific setup
    } catch (error) {
      // Discovery and subscriptions are MQTT work: the next broker connection
      // restarts the feature, so no timer is armed on a half-started one.
      logger.error(`Failed to start feature ${this._featureName}:`, error);
      return;
    }

    // The first sample is an ordinary tick: its failure (a command or a file
    // not there yet) is logged like any later one, and never keeps the timer
    // from being armed, which froze the feature until the next reconnection.
    await this.runUpdate('initial');

    if (this.featureConfig.update_interval_seconds && this.featureConfig.update_interval_seconds > 0) {
      this.updateIntervalId = setInterval(
        async () => {
          if (!this.mqttClient.connected) return;
          await this.runUpdate('scheduled');
        },
        this.featureConfig.update_interval_seconds * 1000,
      );
      logger.debug(`Feature ${this._featureName} scheduled for updates every ${this.featureConfig.update_interval_seconds}s.`);
    }
    logger.info(`Feature ${this._featureName} started.`);
  }

  private async runUpdate(kind: 'initial' | 'scheduled'): Promise<void> {
    try {
      await this.update();
    } catch (error) {
      logger.error(`Error during ${kind} update for ${this._featureName}:`, error);
    }
  }

  /**
   * Stops the feature:
   * - Clears any scheduled updates.
   * - Calls feature-specific cleanup.
   */
  public async stop(): Promise<void> {
    if (this.updateIntervalId) {
      clearInterval(this.updateIntervalId);
      this.updateIntervalId = undefined;
    }
    for (const listener of this.messageListeners) this.mqttClient.removeListener('message', listener);
    this.messageListeners = [];
    await this.cleanup(); // Feature-specific cleanup
    logger.info(`Feature ${this.featureName} stopped.`);
  }

  /**
   * Listen to MQTT messages for as long as the feature runs; stop() removes the listener.
   * A handler that throws or rejects is logged here: EventEmitter ignores the promise an
   * async listener returns, so its rejection was unhandled and the agent exited on it,
   * and a synchronous throw kept the next features' listeners from the message.
   */
  protected listenToMessages(
    listener: (topic: string, payload: Buffer, packet?: IPublishPacket) => void | Promise<void>,
  ): void {
    const report = (error: unknown) =>
      logger.error(`[${this._featureName}] MQTT message handler failed:`, error);
    const isolated = (topic: string, payload: Buffer, packet?: IPublishPacket) => {
      try {
        Promise.resolve(listener(topic, payload, packet)).catch(report);
      } catch (error) {
        report(error);
      }
    };
    this.mqttClient.on('message', isolated);
    this.messageListeners.push(isolated);
  }

  /**
   * Listen to command topics (a button press, a form field, an order): like
   * listenToMessages, minus retained messages. A command is an event, never a state: the
   * broker replays a retained one on every (re)subscription, so the agent would run it
   * again at each start and each reconnection. Every handler that acts on the host goes
   * through here; listenToMessages is for topics whose retained value is the point
   * (discovery configs).
   */
  protected listenToCommands(
    listener: (topic: string, payload: Buffer, packet?: IPublishPacket) => void | Promise<void>,
  ): void {
    const ownTree = this.prefixTopic(`${this._featureName}/`);
    this.listenToMessages((topic, payload, packet) => {
      if (!packet?.retain) return listener(topic, payload, packet);
      // The listener sees every message of the client; only this feature's own tree is its business.
      if (topic.startsWith(ownTree)) {
        logger.warn(`[${this._featureName}] Ignoring a retained message on command topic ${topic}; `
          + 'clear it on the broker with an empty retained publish.');
      }
    });
  }

  /**
   * Publishes the Home Assistant discovery payloads for entities managed by this feature.
   * Concrete classes must implement this to define their entities.
   */
  protected abstract publishDiscovery(): Promise<void>;

  /**
   * Performs the actual data fetching and state publishing for the feature.
   * Concrete classes must implement this.
   */
  protected abstract update(): Promise<void>;

  /**
   * Optional: Feature-specific setup logic to be run once on start.
   * This could include subscribing to MQTT topics for commandable entities,
   * initializing hardware, etc.
   */
  protected async setup(): Promise<void> {
    // Default implementation does nothing. Override in subclasses if needed.
  }

  /**
   * Optional: Feature-specific cleanup logic to be run once on stop.
   */
  protected async cleanup(): Promise<void> {
    // Default implementation does nothing. Override in subclasses if needed.
  }

  /**
   * Helper to publish a Home Assistant discovery payload for an entity.
   * @param component The HA component type (e.g., "sensor", "binary_sensor", "switch").
   * @param objectId A unique ID for this entity within the feature (e.g., "core_0_temp", "total_load").
   * @param payload The discovery payload, excluding common fields like device, availability, unique_id.
   */
  protected async publishEntityDiscovery(component: string, objectId: string, payload: Partial<HaDiscoveryPayload>): Promise<void> {
    if (!this.mqttClient.connected) return;
    const uniqueId = this.entityUniqueId(objectId);
    const discoveryTopic = this.entityDiscoveryTopic(component, uniqueId);

    const fullPayload: HaDiscoveryPayload = {
      // Text entities read the JSON written by publishTextState().
      ...(component === 'text' && { value_template: TEXT_VALUE_TEMPLATE }),
      ...payload,
      unique_id: uniqueId,
      name: payload.name || `${this.deviceInfo.name} ${this._featureName} ${objectId.replace(/_/g, ' ')}`, // Default name generation
      device: this.deviceInfo,
      availability_topic: this.availabilityTopic,
      payload_available: this.payloadAvailable,
      payload_not_available: this.payloadNotAvailable,
      // Ensure state_topic and json_attributes_topic are prefixed correctly if not already absolute
      state_topic: payload.state_topic ? this.prefixTopic(payload.state_topic) : undefined,
      json_attributes_topic: payload.json_attributes_topic ? this.prefixTopic(payload.json_attributes_topic) : undefined,
      command_topic: payload.command_topic ? this.prefixTopic(payload.command_topic) : undefined,
    };

    Object.keys(fullPayload).forEach(key => (fullPayload as any)[key] === undefined && delete (fullPayload as any)[key]);

    try {
      const payloadString = JSON.stringify(fullPayload);
      logger.debug(`[MQTT DISCOVERY] Topic: ${discoveryTopic}, Payload: ${payloadString}`);
      await this.mqttClient.publish(discoveryTopic, payloadString, { retain: true, qos: 1 });
    } catch (error) {
      logger.error(`Failed to publish discovery for ${uniqueId}:`, error);
    }
  }
  
  /**
   * The unique_id (and object_id) of one of this feature's entities. objectId
   * often carries a raw system value — a firewalld zone, an interface or disk
   * name in any script — so it is made legal for a discovery topic here, at
   * the single point every publishEntityDiscovery caller goes through.
   */
  protected entityUniqueId(objectId: string): string {
    return toTopicSegment(`${this.deviceInfo.identifiers[0]}_${this._featureName}_${objectId}`);
  }

  /** The retained discovery config topic for an entity of this device. */
  protected entityDiscoveryTopic(component: string, uniqueId: string): string {
    return discoveryTopic(component, this.deviceInfo.identifiers[0], uniqueId);
  }

  /** Remove an entity published through publishEntityDiscovery from Home Assistant. */
  protected async removeEntityDiscovery(component: string, objectId: string): Promise<void> {
    const topic = this.entityDiscoveryTopic(component, this.entityUniqueId(objectId));
    await this.mqttClient.publish(topic, '', { retain: true, qos: 1 });
  }

  protected prefixTopic(topic: string): string {
    if (topic.startsWith('homeassistant/') || topic.startsWith(this.agentConfig.mqtt.base_topic)) {
      return topic;
    }
    return `${this.baseTopic}/${topic}`;
  }

  /**
   * Retained state of a text entity, as {"value": "..."}. An empty retained
   * MQTT payload means "delete the retained message", so a cleared field sent
   * raw was lost whenever Home Assistant reconnected: its form showed the
   * word "unknown". The JSON is never empty, so it survives.
   */
  protected async publishTextState(topicPath: string, value: string): Promise<void> {
    await this.publishState(topicPath, JSON.stringify({ value }), true);
  }

  protected async publishState(topicPath: string, state: string | number | boolean, retain: boolean = false): Promise<void> {
    if (!this.mqttClient.connected) return;
    const fullTopic = this.prefixTopic(topicPath);
    const payload = String(state);
    logger.debug(`[MQTT STATE] Topic: ${fullTopic}, Payload: ${payload}, Retain: ${retain}`);
    try {
      await this.mqttClient.publish(fullTopic, payload, { retain, qos: 1 });
    } catch (error) {
      logger.error(`Failed to publish state to ${fullTopic}:`, error);
    }
  }

  protected async publishAttributes(topicPath: string, attributes: object, retain: boolean = false): Promise<void> {
    if (!this.mqttClient.connected) return;
    const fullTopic = this.prefixTopic(topicPath);
    const payload = JSON.stringify(attributes);
    logger.debug(`[MQTT ATTR] Topic: ${fullTopic}, Payload: ${payload}, Retain: ${retain}`);
    try {
      await this.mqttClient.publish(fullTopic, payload, { retain, qos: 1 });
    } catch (error) {
      logger.error(`Failed to publish attributes to ${fullTopic}:`, error);
    }
  }
}
