import { afterEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { conductorTestDir } from './conductor-test-dir.js';
import { runDiedBatch } from '../../ux-sim/sim-world/fleet/fleet-died-prelaunch-no-hold.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test.each([
  { remote: 'prelaunch' as const, held: false },
  { remote: 'dead-pid' as const, held: true },
])('harvest of a $remote batch leaves host held=$held', ({ remote, held }) => {
  const dir = conductorTestDir('fleet-died-');
  dirs.push(dir);
  const result = runDiedBatch(dir, remote);
  expect(result.state).toBe('refused');
  // 출처: #43752 — runDiedBatch seeds goal A with 0 attempts and goal B with 2; a requeue must keep both unchanged
  expect(result.goals).toEqual([{ status: 'verified', attempts: 0 }, { status: 'verified', attempts: 2 }]);
  expect(result.hold?.until).toBe(held ? '2026-12-07T00:20:00.000Z' : undefined);
  expect(result.prelaunchEvents).toEqual(held ? [] : [
    { kind: 'batch-died-prelaunch', batch: 'fc-placed', host: 'hand-a' },
  ]);
  expect(result.launched).toEqual(held ? [] : ['hand-a']);
});
