import { expect, test } from 'bun:test';
import { parseRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backlog, restartRace, delayedSpawnRace, interruptedWait, failureVisible, wrapperSpacing } from './LAUNCH-BURST-SPACED.js';

for (const run of [backlog, restartRace, delayedSpawnRace, interruptedWait, failureVisible, wrapperSpacing]) test(run.name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'burst-'));
  try { await run(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

// The main-branch shed carve-out and the PR's spacing must coexist in the same parsed policy.
test('spacing and shed own limit both survive policy parsing', async () => {
  const policy = `version: 1
run_timeout: { default_sec: 60, lag_warn_sec: 10, defer_sec: 10 }
run_concurrency:
  hq_max: 20
  start_rate:
    window_sec: 60
    max: 10
    spacing_sec: 3
    pace_until_sec: 54
    start_lease_sec: 30
    shed:
      load1_per_core: 3
      max: 6
      own: { graphs: [test-graph], max: 2 }
`;
  const rate = parseRunTimeoutPolicy(policy).startRate;
  expect(rate?.pacing).toEqual({ gapMs: 3000, untilMs: 54000, leaseMs: 30000 });
  const expectedOwn = { graphs: ['test-graph'], max: 2 }; // source: #50880 fixture exercises the main-branch shed carve-out
  expect(rate?.shed?.own).toEqual(expectedOwn);
  expect(() => parseRunTimeoutPolicy(policy.replace('start_lease_sec: 30', 'start_lease_sec: 0'))).toThrow();
});

test('pace_until_sec at or above window_sec is rejected', () => {
  const policy = `version: 1
run_timeout: { default_sec: 60, lag_warn_sec: 10, defer_sec: 10 }
run_concurrency:
  hq_max: 20
  start_rate:
    window_sec: 60
    max: 10
    spacing_sec: 3
    pace_until_sec: 60
`;
  expect(() => parseRunTimeoutPolicy(policy)).toThrow(/pace_until_sec/);
});

test('start_lease_sec without pacing fields is rejected', () => {
  const policy = `version: 1
run_timeout: { default_sec: 60, lag_warn_sec: 10, defer_sec: 10 }
run_concurrency:
  hq_max: 20
  start_rate:
    window_sec: 60
    max: 10
    start_lease_sec: 30
`;
  expect(() => parseRunTimeoutPolicy(policy)).toThrow(/spacing_sec/);
});
