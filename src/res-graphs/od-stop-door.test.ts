import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveStepdownHold, stepdownHold } from './od-stop-door';

test('OD-STOP-ONE-DOOR (08:01 incident: a lease end stopped a host the step-down keeps): while the plan runs only it stops on-demand workers', () => {
  const led = { step: 0, draining: { 'w-drain': { since: 'x', quiet: 1 } }, stopped: [{ host: 'w-done' }] };
  expect(stepdownHold(led, 'hq_on_cloud', 'w-keep')).toBe('kept by the guardian step-down (step 0) — on-demand stops go through its KPI gate');
  expect([stepdownHold(led, 'hq_on_cloud', 'w-drain'), stepdownHold(led, 'hq_on_cloud', 'w-done')]).toEqual([null, null]);
  expect(stepdownHold(led, 'hq_local', 'w-keep')).toBeNull();      // HQ home: the plan ended
  expect(stepdownHold(null, 'hq_on_cloud', 'w-keep')).toBeNull();  // no plan running
  const root = mkdtempSync(join(tmpdir(), 'od-door-'));
  try {
    expect(liveStepdownHold(root, 'w-keep')).toBeNull();
    mkdirSync(join(root, 'spot-workers'));
    writeFileSync(join(root, 'spot-workers', 'stepdown.json'), JSON.stringify(led));
    expect(liveStepdownHold(root, 'w-keep')).toContain('kept by the guardian step-down');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
