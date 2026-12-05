import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { features } from './features.js';

// The views as they were before the 2026-12-05 simplification: every entity shown and
// every action reachable. A layout change may fold or move them, never drop them.
const baseline = JSON.parse(readFileSync(new URL('./fixtures/features-baseline.json', import.meta.url)));

// Shown before but already dead: the agent's `system_updates` feature is gone (no source,
// no entity in Home Assistant); Debian packages are the `apt_updates` update entity, with
// Home Assistant's own install action and release notes.
const RETIRED = new Set([
  'binary_sensor.linux_system_agent_linux_system_agent_system_updates_available',
  'button.linux_system_agent_linux_system_agent_system_updates_apply_updates',
  'button.linux_system_agent_linux_system_agent_system_updates_check_now',
  'sensor.linux_system_agent_linux_system_agent_system_updates_count',
  // The only buttons pressed with button.press were those two.
  'button.press',
]);

test('no entity the dashboard showed is gone', () => {
  const now = new Set(features().entities);
  assert.deepEqual(baseline.entities.filter((e) => !now.has(e) && !RETIRED.has(e)), []);
});

test('no action the dashboard offered is gone', () => {
  const now = new Set(features().actions);
  assert.deepEqual(baseline.actions.filter((a) => !now.has(a) && !RETIRED.has(a)), []);
});
