import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphRun } from '../../graph-runner/runner.js';
import { budget, withTickBudget } from '../../kit/tick-clock/index.js';
import { exerciseWatch, watchWorld } from '../../ux-sim/sim-world/supervisors/verb-watch-live-caller.js';

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('same card and timestamp: done then failed child receipts, shadow adds no run', async () => {
  root = mkdtempSync(join(tmpdir(), 'verb-watch-live-'));
  expect(await exerciseWatch(root)).toMatchObject({
    green: { met: true, outcome: 'done' }, red: { met: false, outcome: 'failed' }, shadow: true, exact: true,
  });
}, 30000);

test('deadline records unmet while observe is pending, late success cannot replace it', async () => {
  root = mkdtempSync(join(tmpdir(), 'verb-watch-pending-'));
  const { tick, runs, receipt, observation } = watchWorld(root);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const wall = budget('tick_wall_budget_sec', { tick_wall_budget_sec: 1 });
  let observing = false;
  const result = withTickBudget(wall, () => tick(async () => {
    observing = true;
    await pending;
    return observation;
  }));
  const until = Date.now() + 10000;
  let failed = false;
  try {
    while (Date.now() < until) {
      const file = existsSync(join(root, 'graph-runs', 'verb-watch')) && runs()[0];
      if (file && readGraphRun('verb-watch', file.slice(0, -5), root).status === 'failed') {
        failed = true;
        break;
      }
      await Bun.sleep(20);
    }
    expect(observing && failed).toBe(true);
  } finally {
    release();
    await result;
  }
  expect(receipt(await result)).toMatchObject({ met: false, outcome: 'failed' });
  expect(runs()).toHaveLength(1);
}, 30000);
