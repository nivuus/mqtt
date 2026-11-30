// src/features/vm/VmManager.ts

import { BaseFeature } from '../../core/BaseFeature';
import { MqttClient, FeatureConfig } from '../../core/types';
import { execute_argv } from '../../utils/exec';
import { Validators, rejectInvalid } from '../../utils/validators';
import logger from '../../utils/logger';
import { ActionResult, failure } from '../../core/actionResult';
import { runVmAction } from './virshLifecycle';
import { vmEntityFromDiscovery, isStale } from './staleVmEntities';
import { toObjectId } from '../../homeassistant/discovery/discoveryTopic';

interface VmManagerFeatureConfig extends FeatureConfig {
  vm_names?: string[]; // Optional: specific VMs to manage by name
}

interface VmInfo {
  id: string;
  name: string;
  state: string;
}

export class VmManager extends BaseFeature {
  protected featureConfig: VmManagerFeatureConfig;
  // Object ids of the VMs this feature publishes; undefined while virsh is unreadable.
  private liveVmObjectIds?: Set<string>;

  constructor(mqttClient: MqttClient, featureName: string = 'vm_manager') {
    super(mqttClient, featureName);
    this.featureConfig = this.agentConfig.features[featureName] as VmManagerFeatureConfig ||
                         { enabled: true, update_interval_seconds: 60 };
  }

  /**
   * The VMs libvirt knows, or undefined when virsh could not be read. execute_argv never
   * rejects, so a failed virsh (libvirtd down or restarting) has to be told apart here from
   * an empty list: taken as "no VM", it withdrew every VM entity from Home Assistant.
   */
  private async listVms(): Promise<VmInfo[] | undefined> {
    const result = await execute_argv('virsh', ['-c', 'qemu:///system', 'list', '--all']);
    // execute_argv runs children with LC_ALL=C.utf8, so the header is not localized.
    const header = result.stdout.split('\n')[0] ?? '';
    if (result.exitCode !== 0 || !/^\s*Id\s+Name\s+State\s*$/.test(header)) {
      logger.warn(`[${this.featureName}] 'virsh list --all' could not be read (exit code ${result.exitCode}): ${result.stderr.trim()}`);
      return undefined;
    }
    return this.parseVirshList(result.stdout);
  }

  private parseVirshList(output: string): VmInfo[] {
    const vms: VmInfo[] = [];
    if (!output) return vms;

    const lines = output.split('\n');
    // Skip header lines (usually 2: " Id Name State" and "---------------------------")
    for (let i = 2; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      // Regex to capture Id (can be '-' or number), Name, and State (can have spaces)
      const match = line.match(/^\s*([\w-]+)\s+([\w.-]+)\s+(.*)$/);
      if (match) {
        vms.push({
          id: match[1].trim(),
          name: match[2].trim(),
          state: match[3].trim(),
        });
      }
    }
    return vms;
  }

  protected async publishDiscovery(): Promise<void> {
    // Discovery will be dynamic based on VMs found.
    // We'll create a sensor for each VM's state and control buttons.
    let vmsToMonitor: VmInfo[] = [];
    // Until virsh answers, nothing is known to be gone (see isStale()).
    this.liveVmObjectIds = undefined;
    try {
      logger.debug(`[${this.featureName}] Discovering VMs with 'virsh list --all'`);
      const vms = await this.listVms();
      if (!vms) return; // skip this round: the next restart or reconnection retries
      logger.debug(`[${this.featureName}] Parsed VMs:`, JSON.stringify(vms, null, 2));

      vmsToMonitor = this.monitored(vms);
      
      logger.debug(`[${this.featureName}] VMs to monitor after filtering:`, JSON.stringify(vmsToMonitor, null, 2));
      this.liveVmObjectIds = new Set(vmsToMonitor.map((vm) => toObjectId(vm.name)));

      for (const vm of vmsToMonitor) {
        const vmObjectId = toObjectId(vm.name);
        const baseName = `VM ${vm.name}`;

        // VM State Sensor
        await this.publishEntityDiscovery('sensor', `${vmObjectId}_state`, {
          name: `${baseName} State Sensor`,
          state_topic: this.prefixTopic(`${this.featureName}/${vmObjectId}/state`),
          icon: 'mdi:server', // or mdi:play, mdi:stop based on state
          entity_category: 'diagnostic' as 'diagnostic',
        });

        // No start/stop/restart buttons: powering a VM is the admin-only action
        // (features/admin), and RetiredEntitySweeper withdraws the buttons once declared.
        // Publish initial state during discovery
        await this.updateVmState(vm.name, vm.state);
      }
    } catch (error: any) {
      this.liveVmObjectIds = undefined;
      const errorMessage = error.message || 'Unknown error during VM discovery';
      logger.error(`Error during VM discovery for ${this.featureName}:`, errorMessage, error.stderr || '');
      // If discovery fails, we might not have VM names to publish error states for.
      // Consider a general error sensor for the VmManager feature itself if needed.
    }
  }
  
  protected async setup(): Promise<void> {
    // Subscribe to command topics for all potential VMs.
    // A more optimized approach might subscribe only to discovered/configured VMs.
    // A failed subscription fails setup(): BaseFeature.start() logs it and the
    // next broker connection restarts the feature.
    const commandTopicPattern = this.prefixTopic(`${this.featureName}/+/command`); // '+' is wildcard for VM name
    await this.mqttClient.subscribe(commandTopicPattern);
    this.listenToCommands(this.handleCommand.bind(this));
    // Discovery configs are retained state, replayed on purpose: not a command listener.
    this.listenToMessages(async (topic, payload) => {
      if (topic.startsWith('homeassistant/') && topic.endsWith('/config')) await this.withdrawStaleVm(topic, payload.toString());
    });
    // The broker sends back every retained discovery config of this device:
    // withdrawStaleVm() removes those of VMs libvirt no longer has.
    await this.mqttClient.subscribe(this.discoveryPattern, { qos: 1 });
  }

  private get discoveryPattern(): string {
    return `homeassistant/+/${this.deviceInfo.identifiers[0]}/+/config`;
  }

  private async withdrawStaleVm(topic: string, payload: string): Promise<void> {
    const ref = vmEntityFromDiscovery(this.entityUniqueId(''), payload);
    if (!ref || !isStale(ref, this.liveVmObjectIds)) return;
    logger.info(`[${this.featureName}] VM ${ref.vmObjectId} is gone from libvirt: withdrawing its ${ref.suffix} entity.`);
    // Empty retained payloads delete the retained messages (MQTT spec).
    await this.mqttClient.publish(topic, '', { retain: true, qos: 1 });
    if (ref.suffix === 'state') {
      await this.publishState(`${this.featureName}/${ref.vmObjectId}/state`, '', true);
      await this.publishState(`${this.featureName}/${ref.vmObjectId}/attributes`, '', true);
    }
  }

  private async handleCommand(topic: string, payload: Buffer): Promise<void> {
    const message = payload.toString();
    // Topic structure: .../vm_manager/<vm_object_id>/command
    const topicParts = topic.split('/');
    if (topicParts.length < 3) return; // Not a valid command topic for this feature

    const featureNameSegment = topicParts[topicParts.length - 3];
    const vmObjectIdSegment = topicParts[topicParts.length - 2];
    const commandSegment = topicParts[topicParts.length - 1];

    if (featureNameSegment !== this.featureName || commandSegment !== 'command') {
      return;
    }

    // MQTT carries the button's payload (START); runCommand takes the action's name (start).
    await this.runCommand(vmObjectIdSegment, message.toLowerCase());
  }

  /**
   * Starts, stops (ACPI) or restarts the VM named by its object id. The MQTT buttons and the
   * admin action (features/admin) both come here, and both name the VM by the object id of
   * its entities: the topic segment, which is not the libvirt domain name as soon as the name
   * holds a character outside [a-zA-Z0-9_-] ("win-10.vm" is "win-10_vm"). The domain virsh
   * acts on is the monitored VM whose object id this is. Answers virsh's own message on
   * failure, and publishes the VM's real state either way.
   */
  public async runCommand(vmObjectId: string, command: string): Promise<ActionResult> {
    logger.info(`Received command '${command}' for VM '${vmObjectId}'.`);
    // vmObjectId comes from an MQTT topic or an admin request: validate strictly first.
    if (!Validators.isVmName(vmObjectId)) {
      rejectInvalid('vm_name', vmObjectId, this.featureName);
      return failure('invalid', 'vm');
    }
    // Start, stop and restart only; virshLifecycle holds the argv and the ACPI note.
    if (command !== 'start' && command !== 'stop' && command !== 'restart') {
      logger.warn(`Unknown action '${command}' for VM '${vmObjectId}'.`);
      return failure('invalid', 'command');
    }

    const vms = await this.listVms();
    if (!vms) return failure('virsh', 'virsh could not be read');
    // "a.b" and "a_b" share the object id "a_b": a command must never pick one of them.
    const matches = this.monitored(vms).filter((candidate) => toObjectId(candidate.name) === vmObjectId);
    const vm = matches.length === 1 ? matches[0] : undefined;
    // A name from virsh output is validated too before it is passed back to virsh as argv.
    if (!vm || !Validators.isVmName(vm.name)) {
      logger.warn(`[${this.featureName}] ${matches.length} monitored VMs have the object id '${vmObjectId}': command refused.`);
      return failure('unknown-vm', vmObjectId);
    }

    try {
      // Passed as argv (no shell) so the VM name cannot inject a command; throws on failure.
      const cmdResult = await runVmAction(command, vm.name);
      if (cmdResult.stderr.trim()) logger.warn(`VM '${vm.name}': ${command} stderr: ${cmdResult.stderr.trim()}`);
      logger.info(`VM '${vm.name}': ${command} sent. Triggering update. Output: ${cmdResult.stdout.trim()}`);
      await this.updateVmState(vm.name);
      return { ok: true, vm: vmObjectId, command };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`VM '${vm.name}': ${command} failed: ${errorMessage}`);
      // The VM's real state is unchanged by a refused command (e.g. START on a running VM):
      // publish it, with the failure as an attribute.
      await this.updateVmState(vm.name, undefined, `Command failed: ${errorMessage}`);
      return failure('virsh', errorMessage);
    }
  }

  /** The VMs this feature publishes: those named in vm_names, or all of them. */
  private monitored(vms: VmInfo[]): VmInfo[] {
    const names = this.featureConfig.vm_names;
    return names && names.length > 0 ? vms.filter((vm) => names.includes(vm.name)) : vms;
  }

  protected async update(): Promise<void> {
    let vmsToMonitorNames: string[] = [];
    if (this.featureConfig.vm_names && this.featureConfig.vm_names.length > 0) {
        vmsToMonitorNames = this.featureConfig.vm_names;
    } else {
        // If no specific VMs are configured, discover all and update them
        try {
            logger.debug(`[${this.featureName}] Updating all VMs: fetching list with 'virsh list --all'`);
            const allVms = await this.listVms();
            if (!allVms) return; // states stay as last published until virsh answers
            vmsToMonitorNames = allVms.map(vm => vm.name);
        } catch (error: any) {
            const errorMessage = error.message || 'Unknown error listing VMs during update';
            logger.error(`Error listing all VMs during update for ${this.featureName}:`, errorMessage, error.stderr || '');
            return; // Cannot proceed if we can't list VMs
        }
    }
    
    logger.debug(`[${this.featureName}] Scheduled update for VMs: ${vmsToMonitorNames.join(', ')}`);
    for (const vmName of vmsToMonitorNames) {
        // We always fetch the current state in updateVmState if not provided
        await this.updateVmState(vmName);
    }
  }

  private async updateVmState(vmName: string, state?: string, commandError?: string): Promise<void> {
    const vmObjectId = toObjectId(vmName);
    let currentState = state;
    let attributes: { [key: string]: any } = commandError ? { error: commandError } : {};

    if (!currentState) { // If state not provided, fetch it
        try {
            logger.debug(`[${this.featureName}] Fetching state for VM ${vmName} with 'virsh dominfo ${vmName}'`);
            // Using 'virsh dominfo' might be more reliable for a single VM's state
            // However, 'virsh list --all' is also fine if we parse it correctly.
            // For simplicity, let's stick to 'virsh list --all' and parse.
            const vms = await this.listVms();
            const vmInfo = vms?.find(v => v.name === vmName);
            if (!vms) {
                currentState = 'error';
                attributes.error = 'virsh could not be read';
            } else if (vmInfo) {
                currentState = vmInfo.state;
                attributes.id = vmInfo.id; // Add ID as an attribute
            } else {
                logger.warn(`[${this.featureName}] VM ${vmName} not found in 'virsh list --all' during state update. It might have been deleted.`);
                currentState = 'not_found'; // Or 'deleted'
            }
        } catch (error: any) {
            const errorMessage = error.message || 'Unknown error';
            const errorDetails = error.stderr || '';
            logger.error(`Error fetching state for VM ${vmName} (${this.featureName}):`, errorMessage, errorDetails);
            currentState = 'error';
            attributes.error = `Failed to fetch state: ${errorMessage} ${errorDetails}`.trim();
        }
    } else {
        // If state is provided (e.g., from initial discovery), try to get ID
        try {
            const vmInfo = (await this.listVms())?.find(v => v.name === vmName);
            if (vmInfo) attributes.id = vmInfo.id;
        } catch { /* ignore, ID is optional here */ }
    }
    
    logger.debug(`[${this.featureName}] Publishing state for VM ${vmName}: ${currentState}, Attrs: ${JSON.stringify(attributes)}`);
    await this.publishState(`${this.featureName}/${vmObjectId}/state`, currentState || 'unknown', true);
    if (Object.keys(attributes).length > 0) {
        await this.publishAttributes(`${this.featureName}/${vmObjectId}/attributes`, attributes, true);
    }
  }
}
