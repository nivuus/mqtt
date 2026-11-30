// src/configLayers.ts
//
// The configuration comes in two layers:
//   1. the packaged defaults, /opt/mqtt-system-agent/config/agent.yaml, which every
//      package upgrade replaces so new features and new defaults always arrive;
//   2. the host's own settings, /etc/mqtt-system-agent/agent.yaml, which the package
//      never ships, so no upgrade ever touches it and dpkg never asks about it.
// A key set in the host file wins over the packaged default.

import * as fs from 'fs';
import * as yaml from 'js-yaml';

/** Where the host's settings live. Absent means the host runs on the packaged defaults. */
export const LOCAL_CONFIG_PATH = '/etc/mqtt-system-agent/agent.yaml';

export type Mapping = Record<string, unknown>;

export function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A configuration layer that exists but cannot be used. Thrown, never logged and
 * skipped: an override silently ignored would run the host on settings it opted out
 * of (a UPS monitor for a UPS that is gone).
 */
export class ConfigError extends Error {
  constructor(configPath: string, reason: string) {
    super(`Invalid configuration ${configPath}: ${reason}`);
    this.name = 'ConfigError';
  }
}

/**
 * The file's one YAML document, or undefined for a file with none (empty, or comments only).
 * js-yaml 5's load() throws on a stream without a document; loadAll() returns [] for it.
 */
function parseYaml(configPath: string, contents: string): unknown {
  let documents: unknown[];
  try {
    documents = yaml.loadAll(contents);
  } catch (error) {
    throw new ConfigError(configPath, `is not valid YAML (${(error as Error).message})`);
  }
  if (documents.length > 1) throw new ConfigError(configPath, `holds ${documents.length} YAML documents, not one`);
  return documents[0];
}

/** Reads a YAML file that must exist. */
export function readYaml(configPath: string): unknown {
  let contents: string;
  try {
    contents = fs.readFileSync(configPath, 'utf8');
  } catch (error) {
    throw new ConfigError(configPath, `cannot be read (${(error as Error).message})`);
  }
  return parseYaml(configPath, contents);
}

/**
 * Reads the host override. A missing file, or one holding only comments, means no
 * override; anything else that is not a mapping is an error.
 */
export function readLocalOverride(localPath: string): Mapping | undefined {
  let contents: string;
  try {
    contents = fs.readFileSync(localPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ConfigError(localPath, `cannot be read (${(error as Error).message})`);
  }
  const loaded = parseYaml(localPath, contents);
  if (loaded === undefined || loaded === null) return undefined;
  if (!isMapping(loaded)) throw new ConfigError(localPath, 'is not a YAML mapping');
  return loaded;
}

/**
 * Lays `override` over `base`: mappings merge key by key, at any depth; a scalar or a
 * list in the override replaces the base value whole. Lists are never merged item by
 * item, because a host that lists its monitored interfaces means exactly that list.
 * (deepmerge concatenates lists and lodash.merge merges them by index, so neither fits.)
 */
export function mergeLayers(base: Mapping, override: Mapping): Mapping {
  const merged: Mapping = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = merged[key];
    merged[key] = isMapping(current) && isMapping(value) ? mergeLayers(current, value) : value;
  }
  return merged;
}
