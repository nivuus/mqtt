// src/config.ts

import * as path from 'path';
import { AgentConfig } from './core/types';
import {
  ConfigError, LOCAL_CONFIG_PATH, Mapping, isMapping, mergeLayers, readLocalOverride, readYaml,
} from './configLayers';
// ConfigManager reports its own failures by throwing, never through the logger:
// the logger reads its level from this configuration.
import { version as agentVersion } from '../package.json';

export { ConfigError, LOCAL_CONFIG_PATH } from './configLayers';

const DEFAULT_CONFIG_PATH = path.join(__dirname, '../config/agent.yaml');

/*
 * A configuration the agent cannot run with throws ConfigError. There is no
 * fallback: a missing, empty, truncated or malformed file used to be replaced by
 * a built-in minimal configuration (localhost broker, no credentials, no
 * feature), and the agent then ran doing nothing while systemd reported it
 * healthy. Throwing makes the entry point exit non-zero, so the unit shows it.
 */

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Reads the packaged configuration, lays the host's own settings over it (see
 * configLayers.ts), validates the result, then applies the environment
 * overrides: MQTT_USERNAME / MQTT_PASSWORD win over both files.
 */
export function loadAgentConfig(
  configPath: string,
  env: NodeJS.ProcessEnv = process.env,
  localPath: string = LOCAL_CONFIG_PATH,
): AgentConfig {
  const loaded = readYaml(configPath);
  if (!isMapping(loaded)) throw new ConfigError(configPath, 'the file is empty or is not a YAML mapping');
  const override = readLocalOverride(localPath);
  const root = override ? mergeLayers(loaded, override) : loaded;
  // Once merged, a missing key may be the fault of either file: name both.
  const source = override ? `${configPath} + ${localPath}` : configPath;
  const fail = (reason: string): never => { throw new ConfigError(source, reason); };

  const mqtt = root.mqtt;
  if (!isMapping(mqtt)) fail('the mqtt section is missing');
  const mqttSection = mqtt as Mapping;
  if (!isNonEmptyString(mqttSection.host)) fail('mqtt.host is required');
  if (!isNonEmptyString(mqttSection.base_topic)) fail('mqtt.base_topic is required');
  const port = mqttSection.port ?? 1883;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    fail('mqtt.port must be an integer between 1 and 65535');
  }

  const deviceInfo = root.device_info;
  if (!isMapping(deviceInfo)) fail('the device_info section is missing');
  const deviceSection = deviceInfo as Mapping;
  const rawIdentifiers = deviceSection.identifiers;
  const identifiers = typeof rawIdentifiers === 'string' ? [rawIdentifiers] : rawIdentifiers;
  if (!Array.isArray(identifiers) || identifiers.length === 0 || !identifiers.every(isNonEmptyString)) {
    fail('device_info.identifiers must be a non-empty list of names');
  }

  if (!isMapping(root.features)) fail('the features section is missing');
  if (root.logging !== undefined && !isMapping(root.logging)) fail('logging must be a mapping');

  const config = {
    ...root,
    mqtt: {
      ...mqttSection,
      port,
      username: env.MQTT_USERNAME || mqttSection.username,
      password: env.MQTT_PASSWORD || mqttSection.password,
    },
    device_info: {
      name: 'System Agent',
      manufacturer: 'nivuus',
      model: 'System Agent',
      ...deviceSection,
      identifiers,
      // The version of the running build, never a value copied into the YAML.
      sw_version: agentVersion,
    },
    features: root.features,
    logging: { level: 'info', ...(root.logging as Mapping | undefined) },
  };
  return config as unknown as AgentConfig;
}

// Configuration keys (English identifiers of agent.yaml, not user text) whose value is a credential.
const CREDENTIAL_KEY = /password|passphrase|token|secret/i;

/**
 * The configuration as index.ts logs it, every credential masked: the loaded value
 * carries the broker password of the environment file, and the journal is readable
 * far more widely than that file.
 */
export function describeConfig(config: AgentConfig): string {
  return JSON.stringify(config, (key, value) =>
    CREDENTIAL_KEY.test(key) && typeof value === 'string' && value !== '' ? '***' : value, 2);
}

/**
 * Loads, validates, and provides access to the agent's configuration.
 */
class ConfigManager {
  private static instance: ConfigManager;
  public readonly config: AgentConfig;

  private constructor(configPath: string = DEFAULT_CONFIG_PATH, localPath: string = LOCAL_CONFIG_PATH) {
    this.config = loadAgentConfig(configPath, process.env, localPath);
  }

  public static getInstance(configPath?: string, localPath?: string): ConfigManager {
    if (!ConfigManager.instance) {
      ConfigManager.instance = new ConfigManager(configPath, localPath);
    }
    return ConfigManager.instance;
  }

  public getFeatureConfig(featureName: string) {
    return this.config.features[featureName];
  }
}

let configManagerInstance: ConfigManager;

/**
 * Initializes the ConfigManager singleton instance.
 * This should be called once at application startup.
 * @param configPath Optional path to the packaged configuration file.
 * @param localPath Optional path to the host override (default LOCAL_CONFIG_PATH).
 * @returns The initialized ConfigManager instance.
 * @throws ConfigError when the file is missing, malformed or incomplete.
 */
export function initializeConfigManager(configPath?: string, localPath?: string): ConfigManager {
    if (!configManagerInstance) {
      configManagerInstance = ConfigManager.getInstance(configPath, localPath);
    } else if (configPath) {
      // Use console.warn directly here
      console.warn(`ConfigManager already initialized. Ignoring new config path: ${configPath}. Using previously initialized instance.`);
    }
    return configManagerInstance;
}

/**
 * Retrieves the singleton instance of ConfigManager.
 * Ensure initializeConfigManager has been called prior to this.
 * @returns The ConfigManager instance.
 * @throws Error if ConfigManager is not initialized.
 */
export function getConfigManager(): ConfigManager {
  if (!configManagerInstance) {
    // Fallback to initialize with default path if not already done.
    // Use console.warn directly here
    console.warn("ConfigManager accessed before explicit initialization in main entry point. Initializing with default path.");
    return initializeConfigManager();
  }
  return configManagerInstance;
}
