// src/features/firewall/FirewallManager.ts

import { BaseFeature } from '../../core/BaseFeature';
import { MqttClient, FeatureConfig } from '../../core/types';
import { execute_argv } from '../../utils/exec';
import { rejectInvalid } from '../../utils/validators';
import logger from '../../utils/logger';
import { zonePortForwards, zoneServices, zonePorts, zoneMasquerade, parseActiveZones } from './firewallQueries';
import { EntitySpec, interfaceZoneSensor, interfaceZoneSelect, zoneEntities } from './firewallEntities';
import { controlEntities, RETIRED_FORM_ENTITIES } from './firewallFormEntities';
import { RuleResult } from './firewallRules';
import { changeRule, changeInterfaceZone, ZoneChangeResult } from './firewallChanges';

interface FirewallManagerFeatureConfig extends FeatureConfig {
  // Future config options for firewall management
}

export class FirewallManager extends BaseFeature {
  protected featureConfig: FirewallManagerFeatureConfig;
  private readonly relevantInterfacePatterns = /^(eth|enp|wlp|wlo|ppp)/i; // From project requirements
  private availableZones: string[] = [];

  // Interface to zone mapping
  private interfaceZoneMap: Map<string, string> = new Map();

  constructor(mqttClient: MqttClient, featureName: string = 'firewalld_manager') {
    super(mqttClient, featureName);
    this.featureConfig = this.agentConfig.features[featureName] as FirewallManagerFeatureConfig ||
                         { enabled: true, update_interval_seconds: 300 }; // Default to enabled
  }


  protected async setup(): Promise<void> {
    // rule/set and the interfaces' <iface>_zone_select/set
    const allInputsTopic = this.prefixTopic(`${this.featureName}/+/set`);
    await this.mqttClient.subscribe(allInputsTopic);

    this.listenToCommands(this.handleMqttMessage.bind(this));
  }

  private async handleMqttMessage(topic: string, payload: Buffer): Promise<void> {
    const message = payload.toString();
    if (topic === this.prefixTopic(`${this.featureName}/rule/set`)) {
      await this.handleRuleCommand(message);
      return;
    }
    // An interface's zone select: <iface>_zone_select/set
    const topicPrefix = this.prefixTopic(`${this.featureName}/`);
    const match = topic.startsWith(topicPrefix) && topic.substring(topicPrefix.length).match(/^(.+)_zone_select\/set$/);
    if (match) await this.changeInterfaceZone(match[1], message);
  }

  /**
   * Adds or removes one service, port or forward in one zone, for whichever channel asks:
   * the command topic or the admin WebSocket action. firewallChanges.ts validates, decides
   * and applies; this publishes what Home Assistant shows afterwards.
   */
  public async changeRule(data: unknown): Promise<RuleResult> {
    const result = await changeRule(data, this.availableZones, this.featureName);
    // The zone's lists reach Home Assistant before the answer does.
    if (result.zone && result.failed !== 'refused') {
      await this.publishZone(result.zone).catch((error) => logger.error(`Error refreshing zone ${result.zone}:`, error));
    }
    await this.publishLastAction(result);
    return result;
  }

  private async handleRuleCommand(message: string): Promise<void> {
    let data: unknown;
    try {
      data = JSON.parse(message);
    } catch {
      rejectInvalid('rule', 'json', this.featureName);
      await this.publishLastAction({ id: '', ok: false, failed: 'invalid', detail: 'json' });
      return;
    }
    await this.changeRule(data);
  }

  /** State: a short code; attributes: the command topic and the structured result. */
  private async publishLastAction(result?: RuleResult): Promise<void> {
    const state = !result ? 'ready' : result.ok ? 'ok' : 'error';
    await this.publishState(`${this.featureName}/last_action/state`, state, true);
    await this.publishAttributes(`${this.featureName}/last_action/attributes`, {
      command_topic: this.prefixTopic(`${this.featureName}/rule/set`),
      result: result ?? null,
    }, true);
  }

  /**
   * Moves one of the interfaces this feature manages to another zone, for whichever
   * channel asks. An interface it does not manage is refused as invalid.
   */
  public async changeInterfaceZone(interfaceName: unknown, newZone: unknown): Promise<ZoneChangeResult> {
    const moved = typeof interfaceName === 'string' ? interfaceName : '';
    const zone = typeof newZone === 'string' ? newZone : '';
    const oldZone = this.interfaceZoneMap.get(moved);
    if (!oldZone) {
      rejectInvalid('interface', moved, this.featureName);
      return { ok: false, moved, zone, failed: 'invalid', detail: 'interface' };
    }
    if (oldZone === zone) return { ok: true, moved, zone };

    const result = await changeInterfaceZone(moved, zone, this.featureName);
    if (result.ok) this.interfaceZoneMap.set(moved, zone);
    await this.publishState(`${this.featureName}/${moved}_zone_select/state`, result.ok ? zone : oldZone, true);
    const { moved: _moved, zone: _zone, ...outcome } = result;
    await this.publishLastAction({ id: '', ...outcome });
    return result;
  }

  private async publishSpecs(specs: EntitySpec[]): Promise<void> {
    for (const spec of specs) await this.publishEntityDiscovery(spec.component, spec.objectId, spec.payload as never);
  }

  protected async publishDiscovery(): Promise<void> {
    // Entities follow firewalld: one zone select per interface, one set of
    // rule sensors per active zone. Publication order is pinned by
    // __tests__/FirewallManager.publications.test.ts.
    try {
      const activeZonesOutput = await execute_argv('firewall-cmd', ['--get-active-zones']);
      const zoneInterfaceMap = parseActiveZones(activeZonesOutput.stdout);

      // Get all available zones for management
      const zonesOutput = await execute_argv('firewall-cmd', ['--get-zones']);
      this.availableZones = zonesOutput.stdout.trim().split(/\s+/).filter(zone => zone.length > 0);

      const allInterfaces = new Set<string>();
      zoneInterfaceMap.forEach(interfaces => interfaces.forEach(iface => allInterfaces.add(iface)));
      const topic = (path: string) => this.prefixTopic(path);
      const feature = this.featureName;

      for (const iface of allInterfaces) {
        if (this.relevantInterfacePatterns.test(iface)) await this.publishSpecs(interfaceZoneSensor(feature, topic, iface));
      }

      await this.publishSpecs(controlEntities(feature, topic));

      // A zone select for each relevant interface, bridges included.
      for (const iface of allInterfaces) {
        const isRelevant = this.relevantInterfacePatterns.test(iface) || iface.includes('Bridge');
        if (isRelevant) {
          const currentZone = Array.from(zoneInterfaceMap.entries()).find(([_, interfaces]) => interfaces.includes(iface))?.[0] || 'public';
          this.interfaceZoneMap.set(iface, currentZone);
          await this.publishSpecs(interfaceZoneSelect(feature, topic, iface, this.availableZones));
          await this.publishState(`${this.featureName}/${iface}_zone_select/state`, currentZone, true);
          await this.publishAttributes(`${this.featureName}/${iface}_zone_select/attributes`, { interface: iface }, true);
        }
      }


      for (const zone of zoneInterfaceMap.keys()) {
        await this.publishSpecs(zoneEntities(feature, topic, zone));
      }

      // The global port and forward forms gave way to per-zone editing (rule/set).
      for (const [component, objectId] of RETIRED_FORM_ENTITIES) await this.removeEntityDiscovery(component, objectId);

      await this.publishLastAction();

    } catch (error) {
      logger.error(`Error during firewall discovery for ${this.featureName}:`, error);
    }
  }

  protected async update(): Promise<void> {
    try {
      const activeZonesOutput = await execute_argv('firewall-cmd', ['--get-active-zones']);
      const zoneInterfaceMap = parseActiveZones(activeZonesOutput.stdout);

      const interfaceToZone: { [iface: string]: string } = {};
      const activeZoneDetails: { [zone: string]: string[] } = {};

      zoneInterfaceMap.forEach((interfaces, zone) => {
        activeZoneDetails[zone] = interfaces;
        interfaces.forEach(iface => {
          if (this.relevantInterfacePatterns.test(iface)) {
            interfaceToZone[iface] = zone;
          }
        });
      });

      for (const iface in interfaceToZone) {
        await this.publishState(`${this.featureName}/${iface}/zone/state`, interfaceToZone[iface], true);
        // Update internal mapping
        this.interfaceZoneMap.set(iface, interfaceToZone[iface]);
      }

      // Publish summary sensor
      const zoneCount = Object.keys(activeZoneDetails).length;
      await this.publishState(`${this.featureName}/active_zones/state`, `${zoneCount} active zone(s)`, true);
      await this.publishAttributes(`${this.featureName}/active_zones/attributes`, activeZoneDetails, true);

      // Publish zone details (port forwards, services, ports, masquerade) for each active zone
      for (const zone of zoneInterfaceMap.keys()) await this.publishZone(zone);
    } catch (error) {
      logger.error(`Error updating firewall status for ${this.featureName}:`, error);
    }
  }

  /** One zone's rule sensors: port forwards, services, ports, masquerade. */
  private async publishZone(zone: string): Promise<void> {
    // Port forwards
    const forwards = await zonePortForwards(zone);
    await this.publishState(`${this.featureName}/${zone}/port_forwards/state`, forwards.length.toString(), true);
    await this.publishAttributes(`${this.featureName}/${zone}/port_forwards/attributes`, { forwards }, true);

    // Services
    const services = await zoneServices(zone);
    await this.publishState(`${this.featureName}/${zone}/services/state`, services.length.toString(), true);
    await this.publishAttributes(`${this.featureName}/${zone}/services/attributes`, { services }, true);

    // Ports
    const ports = await zonePorts(zone);
    await this.publishState(`${this.featureName}/${zone}/ports/state`, ports.length.toString(), true);
    await this.publishAttributes(`${this.featureName}/${zone}/ports/attributes`, { ports }, true);

    // Masquerade
    const masquerade = await zoneMasquerade(zone);
    await this.publishState(`${this.featureName}/${zone}/masquerade/state`, masquerade ? 'ON' : 'OFF', true);
  }
}
