// src/__tests__/configLayers.test.ts
//
// The host's settings live in a file the package never ships, laid over the
// packaged defaults. Every dpkg -i used to overwrite the one config file, and the
// host's own edits (the UPS monitor turned off) had to be re-applied by hand.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadAgentConfig, ConfigError } from '../config';
import { mergeLayers } from '../configLayers';

const PACKAGED = `
mqtt:
  host: "broker.test"
  base_topic: "system_agent"
device_info:
  identifiers: ["nivuus"]
features:
  ups_monitor:
    enabled: true
    update_interval_seconds: 30
  network_traffic:
    enabled: true
    interfaces: ["enp5s0", "ppp0", "localBridge"]
`;

let dir: string;
let packaged: string;
let local: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-layers-'));
  packaged = path.join(dir, 'agent.yaml');
  local = path.join(dir, 'local.yaml');
  fs.writeFileSync(packaged, PACKAGED);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const load = () => loadAgentConfig(packaged, {}, local);

describe('the host override', () => {
  it('is optional: without it the packaged defaults apply', () => {
    expect(load().features.ups_monitor.enabled).toBe(true);
  });

  it('wins over the packaged value it names, and leaves its siblings alone', () => {
    fs.writeFileSync(local, 'features:\n  ups_monitor:\n    enabled: false\n');
    const config = load();
    expect(config.features.ups_monitor).toEqual({ enabled: false, update_interval_seconds: 30 });
    expect(config.features.network_traffic.enabled).toBe(true);
    expect(config.mqtt.host).toBe('broker.test');
  });

  it('replaces a list whole instead of merging it item by item', () => {
    fs.writeFileSync(local, 'features:\n  network_traffic:\n    interfaces: ["enp5s0.832"]\n');
    expect(load().features.network_traffic.interfaces).toEqual(['enp5s0.832']);
  });

  it('holding only comments counts as no override', () => {
    fs.writeFileSync(local, '# host settings go here\n');
    expect(load().features.ups_monitor.enabled).toBe(true);
  });

  it('an empty file counts as no override', () => {
    fs.writeFileSync(local, '');
    expect(load().features.ups_monitor.enabled).toBe(true);
  });

  it('stops the agent when it holds more than one document', () => {
    fs.writeFileSync(local, 'features: {}\n---\nfeatures: {}\n');
    expect(load).toThrow(/local\.yaml: holds 2 YAML documents/);
  });

  it('keeps any script in its values intact', () => {
    fs.writeFileSync(local, 'device_info:\n  name: "Сервер 家 خادم"\n');
    expect(load().device_info.name).toBe('Сервер 家 خادم');
  });

  it('stops the agent when it is malformed, naming the file', () => {
    fs.writeFileSync(local, 'features:\n  ups_monitor: [enabled\n');
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(/local\.yaml/);
  });

  it('stops the agent when it is not a mapping', () => {
    fs.writeFileSync(local, '- enabled: false\n');
    expect(load).toThrow(/local\.yaml: is not a YAML mapping/);
  });

  it('is validated together with the packaged file', () => {
    fs.writeFileSync(local, 'mqtt:\n  host: ""\n');
    expect(load).toThrow(/agent\.yaml \+ .*local\.yaml: mqtt\.host is required/);
  });
});

describe('mergeLayers', () => {
  it('does not mutate either layer', () => {
    const base = { a: { b: 1, c: 2 } };
    const override = { a: { b: 3 } };
    expect(mergeLayers(base, override)).toEqual({ a: { b: 3, c: 2 } });
    expect(base).toEqual({ a: { b: 1, c: 2 } });
    expect(override).toEqual({ a: { b: 3 } });
  });

  it('lets a scalar replace a mapping and the reverse', () => {
    expect(mergeLayers({ a: { b: 1 } }, { a: null })).toEqual({ a: null });
    expect(mergeLayers({ a: 1 }, { a: { b: 2 } })).toEqual({ a: { b: 2 } });
  });
});
