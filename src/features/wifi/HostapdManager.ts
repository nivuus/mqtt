// src/features/wifi/HostapdManager.ts
//
// Home Assistant control of the hostapd networks: one entity set per SSID, an
// "add network" form, and a reload button. File edits live in hostapdConfigText,
// file I/O and hostapd control in hostapdService.
//
// Passphrases are write-only: a typed one is staged in memory until Apply or
// Add, and none is published, except the guest network's join data
// (publishGuestJoin: topics guest/state and guest/attributes), which is meant to
// be handed out. A retained state is readable by every broker account allowed
// on this tree and by every Home Assistant account, and stays in the recorder's
// history.

import { BaseFeature } from '../../core/BaseFeature';
import { MqttClient, FeatureConfig } from '../../core/types';
import logger from '../../utils/logger';
import { ActionResult, failure } from '../../core/actionResult';
import { SecurityType, isSecurityType, networkConfigProblem, networkProblemText } from './securityProfiles';
import {
  NetworkConfig, BssConfig, parseNetworkConfig, parseBssConfigs, listBridges, addBss, removeNetwork, defaultBridge,
} from './hostapdConfigText';
import { RadioFile, planNetworkUpdate, planRefusalText } from './networkUpdate';
import { Band, BANDS, radioBand } from './networkSettings';
import { changeRadio, radioAttributes, readRadio } from './radioChange';
import { radioHost } from './radioHost';
import { ApplyMode, ApplyResult, readHostapdConfig, writeHostapdConfig, applyToHostapd } from './hostapdService';
import { SerialQueue } from '../vpn/serialQueue';
import { NetworkChanges, NewNetworkRequest, RadioRequest, WifiAction, WifiFailure, WifiResult } from './wifiChanges';
import { EntitySpec, globalEntities, networkEntities, guestEntity, radioEntity, bandsLabel } from './hostapdEntities';
import { guestJoinInfo } from './guestJoin';
import { GUEST_BRIDGE } from '../network/lanBridges';

interface HostapdManagerFeatureConfig extends FeatureConfig {
  config_paths?: string[];
}

interface NewNetworkForm {
  ssid: string;
  password: string;
  securityType: string;
  bridge: string;
}

export class HostapdManager extends BaseFeature {
  protected featureConfig: HostapdManagerFeatureConfig;
  private networks: Map<string, NetworkConfig> = new Map();
  private bridges: string[] = [];
  private bsses: BssConfig[] = []; // every BSS of every file, unmerged: the guest join data is derived from these
  private fileBands: Map<string, Band> = new Map(); // each radio file's band, from its hw_mode
  private radioDiscovered = false;
  private pendingChanges: Map<string, Partial<NetworkConfig>> = new Map();
  private form: NewNetworkForm = { ssid: '', password: '', securityType: 'WPA2/WPA3-Mixed', bridge: '' };
  private networkIdCounter = 0;
  private ssidToId: Map<string, number> = new Map();
  private discovered: Set<string> = new Set();
  /** What the guest entity last showed: 'published', or why it was withdrawn; unset before the first look. */
  private guestStatus?: 'published' | 'none' | 'ambiguous';
  private readonly changes = new SerialQueue();

  constructor(mqttClient: MqttClient, featureName: string = 'hostapd_manager') {
    super(mqttClient, featureName);
    this.featureConfig = this.agentConfig.features[featureName] as HostapdManagerFeatureConfig ||
                         { enabled: true, update_interval_seconds: 3600, config_paths: [] };
    if (!Array.isArray(this.featureConfig.config_paths)) {
      this.featureConfig.config_paths = [];
    }
  }

  private get configPaths(): string[] {
    return this.featureConfig.config_paths ?? [];
  }

  protected async setup(): Promise<void> {
    await this.mqttClient.subscribe(this.prefixTopic(`${this.featureName}/command/#`));
    await this.mqttClient.subscribe(this.prefixTopic(`${this.featureName}/+/set`));
    await this.mqttClient.subscribe(this.prefixTopic(`${this.featureName}/+/+/set`));
    await this.mqttClient.subscribe(this.prefixTopic(`${this.featureName}/+/command/+`));
    this.listenToCommands(this.handleMqttMessage.bind(this));
  }

  private async report(message: string): Promise<void> {
    await this.publishState(`${this.featureName}/last_action/state`, message, true);
  }

  private async handleMqttMessage(topic: string, payload: Buffer): Promise<void> {
    const prefix = this.prefixTopic(`${this.featureName}/`);
    if (!topic.startsWith(prefix)) return;
    const message = payload.toString();
    const parts = topic.substring(prefix.length).split('/');

    const formFields: Record<string, keyof NewNetworkForm> = {
      new_ssid_input: 'ssid', new_password_input: 'password',
      new_security_select: 'securityType', new_bridge_select: 'bridge',
    };
    if (parts.length === 2 && parts[1] === 'set' && formFields[parts[0]]) {
      this.form[formFields[parts[0]]] = message;
      if (formFields[parts[0]] === 'password') return; // staged, never echoed
      if (parts[0].endsWith('_input')) await this.publishTextState(`${this.featureName}/${parts[0]}/state`, message);
      else await this.publishState(`${this.featureName}/${parts[0]}/state`, message, true);
      return;
    }
    if (parts[0] === 'command') {
      if (parts[1] === 'add_hotspot' && message === 'ADD_HOTSPOT') await this.addStagedNetwork();
      if (parts[1] === 'reload_hostapd' && message === 'RELOAD_HOSTAPD') await this.reload();
      return;
    }
    if (parts.length < 3 || !parts[0].startsWith('network_')) return;
    const id = parseInt(parts[0].substring('network_'.length), 10);
    const ssid = this.getSsidFromId(id);
    if (!ssid || !this.networks.has(ssid)) return;

    if (parts[2] === 'set') {
      const pending = this.pendingChanges.get(ssid) ?? {};
      if (parts[1] === 'name') pending.ssid = message;
      if (parts[1] === 'password') pending.password = message;
      if (parts[1] === 'security' && isSecurityType(message)) pending.securityType = message;
      this.pendingChanges.set(ssid, pending);
      if (parts[1] === 'password') return; // staged, never echoed
      const topicPath = `${this.featureName}/network_${id}/${parts[1]}/state`;
      if (parts[1] === 'security') await this.publishState(topicPath, message, true);
      else await this.publishTextState(topicPath, message);
    } else if (parts[1] === 'command' && parts[2] === 'apply' && message === 'APPLY') {
      await this.updateNetwork(ssid, this.pendingChanges.get(ssid) ?? {});
    } else if (parts[1] === 'command' && parts[2] === 'delete' && message === 'DELETE') {
      await this.deleteNetwork(ssid);
    }
  }

  /** Publishes the English report of a refusal on the last-action sensor; returns its result. */
  private async refuse(action: WifiAction, ssid: string, failed: WifiFailure, text: string, detail?: string): Promise<WifiResult> {
    await this.report(text);
    return { ok: false, action, ssid, failed, ...(detail !== undefined && { detail }) };
  }

  /** Rewrite every file with `edit`; returns the host's message when the change could not be written. */
  private async writeFiles(files: string[], edit: (content: string, file: string) => string): Promise<string | null> {
    try {
      // Every edit is computed before anything is written: one bad file leaves all untouched.
      const updated = await Promise.all(files.map(async (file) => [file, edit(await readHostapdConfig(file), file)] as const));
      for (const [file, content] of updated) await writeHostapdConfig(file, content);
      return null;
    } catch (error: any) {
      logger.error(`hostapd configuration change failed: ${error.message}`);
      return String(error.message);
    }
  }

  private async applyAndReport(mode: ApplyMode, done: string): Promise<ApplyResult> {
    await this.report(mode === 'restart' ? `${done}: restarting hostapd (Wi-Fi off ~15 s)...` : `${done}: reloading hostapd...`);
    const result = await applyToHostapd(mode);
    await this.report(result.ok ? `${done}: done (${result.detail})` : `${done}: saved but NOT applied: ${result.detail}`);
    await this.update();
    return result;
  }

  /** Hand a written change to hostapd and answer for it. */
  private async applyChange(action: WifiAction, ssid: string, mode: ApplyMode, done: string): Promise<WifiResult> {
    const result = await this.applyAndReport(mode, done);
    return result.ok ? { ok: true, action, ssid, applied: mode } : { ok: false, action, ssid, failed: 'apply', detail: result.detail };
  }

  /**
   * Has hostapd re-read its files (SIGHUP): every Wi-Fi client re-associates. Serves the
   * reload button and the admin action, and waits for a change in progress: a reload in
   * the middle of a rewrite would load half the change.
   */
  public reload(): Promise<ActionResult> {
    return this.changes.run(async () => {
      const result = await this.applyAndReport('reload', 'Reload');
      return result.ok ? { ok: true, applied: 'reload' } : failure('reload', result.detail);
    });
  }

  // The three changes below serve both channels: the MQTT form entities (handleMqttMessage)
  // and the admin WebSocket actions. One at a time: each rewrites the same files.

  /** Adds a network as a new BSS on every radio. */
  public createNetwork(request: NewNetworkRequest): Promise<WifiResult> {
    return this.changes.run(async () => {
      const { ssid, password, securityType } = request;
      const refuse = (failed: WifiFailure, text: string, detail?: string) => this.refuse('create', ssid, failed, text, detail);
      const bridge = request.bridge || this.defaultBridge();
      const problem = networkConfigProblem(ssid, password, securityType);
      if (problem) return refuse('invalid', `Validation error: ${networkProblemText(problem, securityType)}`, problem);
      if (!this.bridges.includes(bridge)) return refuse('unknown-bridge', `Error: unknown bridge ${bridge}`, bridge);
      if (this.networks.has(ssid)) return refuse('exists', `Error: network ${ssid} already exists`);
      if (this.configPaths.length === 0) return refuse('no-config', 'Error: no hostapd config paths configured');

      const network = { ssid, password, securityType: securityType as SecurityType, bridge };
      const error = await this.writeFiles(this.configPaths, (content) => addBss(content, network).content);
      if (error) return refuse('write', `Error: ${error}`, error);
      return this.applyChange('create', ssid, 'restart', `Add ${ssid} on ${bridge}`);
    });
  }

  /**
   * Renames a network, changes its passphrase or security, hides it, isolates its clients,
   * or moves it between radios. Every file is planned before any is written
   * (networkUpdate.ts); a move between radios needs a restart, the rest a reload.
   */
  public updateNetwork(ssid: string, changes: NetworkChanges): Promise<WifiResult> {
    return this.changes.run(async () => {
      const refuse = (failed: WifiFailure, text: string, detail?: string) => this.refuse('update', ssid, failed, text, detail);
      const network = this.networks.get(ssid);
      if (!network) return refuse('unknown-network', `Error: unknown network ${ssid}`);
      if (Object.keys(changes).length === 0) return refuse('no-change', `No changes to apply for ${ssid}`);
      let files: RadioFile[];
      try {
        files = await Promise.all(this.configPaths.map(async (path) => ({ path, content: await readHostapdConfig(path) })));
      } catch (error: any) {
        return refuse('write', `Error: ${error.message}`, String(error.message));
      }
      const plan = planNetworkUpdate(files, network, changes, (name) => this.networks.has(name));
      if (!plan.ok) {
        return refuse(plan.failed, planRefusalText(plan, ssid, changes.securityType ?? network.securityType), plan.detail);
      }
      const newSsid = plan.ssid;

      const error = await this.writeFiles([...plan.contents.keys()], (_content, file) => plan.contents.get(file)!);
      // Not written: the network still has its old SSID, its entities and its pending edits.
      if (error) return refuse('write', `Error: ${error}`, error);
      this.pendingChanges.delete(ssid);
      if (newSsid !== ssid) {
        // Keep the entity id: the HA entities follow the network through a rename. This must
        // happen before applyAndReport's update() publishes the networks read back from disk.
        this.ssidToId.set(newSsid, this.ssidToId.get(ssid)!);
        this.ssidToId.delete(ssid);
        this.discovered.delete(ssid);
        this.discovered.add(newSsid);
      }
      return this.applyChange('update', ssid, plan.mode, `Update ${ssid}`);
    });
  }

  /** Moves the 5 GHz radio to another channel or width; it comes back if hostapd never gets there. */
  public changeRadio(request: RadioRequest): Promise<WifiResult> {
    return this.changes.run(async () => {
      const result = await changeRadio(radioHost((m) => this.report(m)), this.configPaths, request);
      await this.update();
      return result;
    });
  }

  /** Removes a network that is not a radio's main one. */
  public deleteNetwork(ssid: string): Promise<WifiResult> {
    return this.changes.run(async () => {
      const refuse = (failed: WifiFailure, text: string, detail?: string) => this.refuse('delete', ssid, failed, text, detail);
      const network = this.networks.get(ssid);
      if (!network) return refuse('unknown-network', `Error: unknown network ${ssid}`);
      if (network.isPrimary) {
        return refuse('primary', `Error: ${ssid} is a radio's main network and cannot be deleted (rename it instead)`);
      }
      const error = await this.writeFiles(network.configFiles, (content) => removeNetwork(content, ssid));
      if (error) return refuse('write', `Error: ${error}`, error);
      this.pendingChanges.delete(ssid);
      return this.applyChange('delete', ssid, 'restart', `Delete ${ssid}`);
    });
  }

  /** The add form's button: creates the staged network, then empties the form. */
  private async addStagedNetwork(): Promise<void> {
    const result = await this.createNetwork({ ...this.form });
    // Written, even if hostapd then refused it: the form's values are used up.
    if (!result.ok && result.failed !== 'apply') return;
    this.form = { ...this.form, ssid: '', password: '' };
    await this.publishTextState(`${this.featureName}/new_ssid_input/state`, '');
    await this.publishTextState(`${this.featureName}/new_password_input/state`, '');
  }

  private defaultBridge(): string {
    return defaultBridge(this.networks.values(), this.bridges);
  }

  private async loadNetworks(): Promise<boolean> {
    const networks = new Map<string, NetworkConfig>();
    const bridges = new Set<string>();
    const bsses: BssConfig[] = [];
    const fileBands = new Map<string, Band>();
    let failed = false;
    for (const path of this.configPaths) {
      try {
        const content = await readHostapdConfig(path);
        const band = radioBand(content);
        if (band) fileBands.set(path, band);
        listBridges(content).forEach((b) => bridges.add(b));
        bsses.push(...parseBssConfigs(content));
        parseNetworkConfig(content, path).forEach((network, ssid) => {
          const existing = networks.get(ssid);
          if (!existing) return networks.set(ssid, network);
          existing.configFiles.push(...network.configFiles.filter((f) => !existing.configFiles.includes(f)));
          existing.bssInterfaces = [...(existing.bssInterfaces ?? []), ...(network.bssInterfaces ?? [])];
          existing.isPrimary = existing.isPrimary || network.isPrimary;
          existing.hidden = existing.hidden || network.hidden;
        });
      } catch (error: any) {
        logger.error(`Error reading hostapd config ${path}: ${error.message}`);
        failed = true;
      }
    }
    this.networks = networks;
    this.bridges = [...bridges];
    this.bsses = bsses;
    this.fileBands = fileBands;
    return !failed;
  }

  private async publishSpecs(specs: EntitySpec[]): Promise<void> {
    for (const spec of specs) await this.publishEntityDiscovery(spec.component, spec.objectId, spec.payload as any);
  }

  protected async publishDiscovery(): Promise<void> {
    await this.loadNetworks();
    const topic = (path: string) => this.prefixTopic(path);
    await this.publishSpecs(globalEntities(this.featureName, topic, this.bridges));
    this.form.bridge = this.defaultBridge();
    await this.report('Ready');
    await this.publishTextState(`${this.featureName}/new_ssid_input/state`, '');
    await this.publishTextState(`${this.featureName}/new_password_input/state`, '');
    await this.publishState(`${this.featureName}/new_security_select/state`, this.form.securityType, true);
    await this.publishState(`${this.featureName}/new_bridge_select/state`, this.form.bridge, true);
    await this.publishNetworkStates();
  }

  protected async update(): Promise<void> {
    const ok = await this.loadNetworks();
    if (!ok && this.networks.size === 0) {
      await this.publishState(`${this.featureName}/ssids_count/state`, 'Error', true);
      await this.publishAttributes(`${this.featureName}/ssids_list/attributes`, { error: 'Failed to read one or more config files.', list: [] }, true);
      return;
    }
    const list = [...this.networks.values()].map((n) => ({
      name: n.ssid, sources: n.configFiles.map((f) => f.split('/').pop() || f),
      security: n.securityType, bands: bandsLabel(this.bandsOf(n)), bridge: n.bridge ?? '',
    }));
    await this.publishState(`${this.featureName}/ssids_count/state`, this.networks.size, true);
    await this.publishAttributes(`${this.featureName}/ssids_list/attributes`, { list }, true);
    await this.publishNetworkStates();
    await this.publishRadio();
  }

  private bandsOf(network: NetworkConfig): Band[] {
    return BANDS.filter((band) => network.configFiles.some((f) => this.fileBands.get(f) === band));
  }

  /**
   * The 5 GHz radio: state = the channel it really uses (iw), attributes = its width, what
   * its file says, and every channel/width it can take (`<channel>/<width>`, with radar
   * listen). Withdrawn when no file is a 5 GHz radio.
   */
  private async publishRadio(): Promise<void> {
    const path = [...this.fileBands].find(([, band]) => band === '5')?.[0];
    let radio;
    try {
      radio = path ? await readRadio(radioHost((m) => this.report(m)), path) : undefined;
    } catch (error: any) {
      logger.error(`Cannot read the 5 GHz radio: ${error.message}`);
    }
    if (!radio) {
      if (this.radioDiscovered) await this.removeEntityDiscovery('sensor', 'radio_5ghz');
      this.radioDiscovered = false;
      return;
    }
    if (!this.radioDiscovered) {
      await this.publishSpecs([radioEntity(this.featureName, (p) => this.prefixTopic(p))]);
      this.radioDiscovered = true;
    }
    await this.publishState(`${this.featureName}/radio_5ghz/state`, radio.live ? radio.live.channel : 'off', true);
    await this.publishAttributes(`${this.featureName}/radio_5ghz/attributes`, radioAttributes(radio), true);
  }

  private async publishNetworkStates(): Promise<void> {
    for (const [ssid, network] of this.networks) {
      const id = this.getNetworkId(ssid);
      if (!this.discovered.has(ssid)) {
        await this.publishSpecs(networkEntities(this.featureName, (path) => this.prefixTopic(path), id, ssid));
        this.discovered.add(ssid);
      }
      const state = (path: string, value: string) => this.publishState(`${this.featureName}/network_${id}/${path}/state`, value, true);
      await this.publishTextState(`${this.featureName}/network_${id}/name/state`, network.ssid);
      // Always the empty value: it also overwrites a passphrase retained by an older agent.
      await this.publishTextState(`${this.featureName}/network_${id}/password/state`, '');
      await state('security', network.securityType);
      await state('status', `Active (${bandsLabel(this.bandsOf(network))})`);
      await this.publishAttributes(`${this.featureName}/network_${id}/status/attributes`, {
        hidden: network.hidden, isolated: network.isolated, bands: this.bandsOf(network), main: network.isPrimary,
      }, true);
    }
    await this.publishGuestJoin();
  }

  /**
   * The guest network's join data, for the wall tablets' QR code. It is the only passphrase
   * ever published: the guests' own, which the home shows to whoever visits. Without exactly
   * one guest network the entity is withdrawn and its retained values cleared.
   */
  private async publishGuestJoin(): Promise<void> {
    const result = guestJoinInfo(this.bsses, GUEST_BRIDGE);
    const status = result.ok ? 'published' : result.reason;
    if (result.ok) {
      if (this.guestStatus !== 'published') {
        await this.publishSpecs([guestEntity(this.featureName, (path) => this.prefixTopic(path))]);
      }
      await this.publishState(`${this.featureName}/guest/state`, result.join.ssid, true);
      await this.publishAttributes(`${this.featureName}/guest/attributes`, result.join, true);
    } else {
      await this.removeEntityDiscovery('sensor', 'guest_wifi');
      // An empty retained payload deletes the retained message.
      await this.publishState(`${this.featureName}/guest/state`, '', true);
      await this.publishState(`${this.featureName}/guest/attributes`, '', true);
      if (this.guestStatus !== status) {
        logger.warn(result.reason === 'none'
          ? `No Wi-Fi network on bridge ${GUEST_BRIDGE}: the guest join entity is withdrawn`
          : `Several different Wi-Fi networks on bridge ${GUEST_BRIDGE}: the guest join entity is withdrawn`);
      }
    }
    this.guestStatus = status;
  }

  private getNetworkId(ssid: string): number {
    if (!this.ssidToId.has(ssid)) this.ssidToId.set(ssid, ++this.networkIdCounter);
    return this.ssidToId.get(ssid)!;
  }

  private getSsidFromId(networkId: number): string | undefined {
    for (const [ssid, id] of this.ssidToId) if (id === networkId) return ssid;
    return undefined;
  }
}
