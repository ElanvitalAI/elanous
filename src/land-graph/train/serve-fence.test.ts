import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import { observeServeFence } from '../../ux-sim/sim-world/supervisors/train-serve-fence.js';
import { trainDepartureLease } from './serve-fence.js';

test('C1/E1/U1: the old HQ finishes its train and leaves the next car queued after handoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-serve-fence-'));
  try {
    const result = await observeServeFence(root);
    expect(result.started).toEqual([1]);
    expect(result.finished).toEqual([1]);
    expect(result.queue).toBe('2|waiting\n');
    expect(result.events).toContainEqual(expect.objectContaining({
      event: 'train.serve-fenced', holder: 'successor', reason: 'not-holder',
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisors shard discovers and runs the handoff scene on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-serve-fence-scene-'));
  const packRoot = join(import.meta.dir, '../../ux-sim/worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'TRAIN-SERVE-FENCE',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/train-serve-fence.json'),
      expectBaseFile: null,
      runDir: root,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000); // Source: #46032 repair, cold discovery and both engines took 16 seconds on the repair host.

test('departure requires a reachable arbiter and a current, unreleased local lease', () => {
  const local = () => 'local';
  const record = { holder: local(), generation: 1, acquiredAt: 1, renewedAt: 1, ttlSeconds: 10 };
  expect(trainDepartureLease(() => ({ record, expired: false, ageSeconds: 0 }), local).run).toBe(true);
  expect(trainDepartureLease(() => ({ record, expired: true, ageSeconds: 11 }), local).run).toBe(false);
  expect(trainDepartureLease(() => ({ record: { ...record, renewedAt: 0 }, expired: false, ageSeconds: 1 }), local).run).toBe(false);
  expect(trainDepartureLease(() => ({ record: null, expired: null, ageSeconds: null }), local).run).toBe(false);
  expect(trainDepartureLease(() => { throw new Error('arbiter unavailable'); }, local).run).toBe(false);
});

test('assigned watchdog preserves both the queue and assignment on denial or a stalled child', () => {
  const result = Bun.spawnSync([
    'python3', new URL('../../../scripts/train/test_serve_watchdog.py', import.meta.url).pathname,
  ], { timeout: 15_000 }); // Source: #46032 watchdog fixture, two worker runs with individual 8-second deadlines.
  expect(result.exitCode, result.stderr.toString()).toBe(0);
});
