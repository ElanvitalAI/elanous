import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('both CLI modes isolate inherited queue and lock while preserving explicit overrides', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-land-queue-'));
  const scenario = 'SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE';
  const previous = { queue: process.env.LAND_TRAIN_QUEUE, lock: process.env.LAND_TRAIN_QUEUE_LOCK };
  try {
    process.env.LAND_TRAIN_QUEUE = 'external-parent-queue';
    process.env.LAND_TRAIN_QUEUE_LOCK = 'external-parent-lock';
    const result = await runSimWorlds({
      worldId: 'graph', only: scenario, stateRoot: root, runId: 'queue', seed: 1,
      engine: 'graph', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([{ scenario, expected: 'green', actual: 'pass', verdict: 'pass' }]);
    const recDir = result.scenarios[0]!.dir;
    expect(process.env.LAND_TRAIN_QUEUE).toBe('external-parent-queue');
    expect(process.env.LAND_TRAIN_QUEUE_LOCK).toBe('external-parent-lock');
    const events = readFileSync(join(recDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const isolation = events.find(e => e.kind === 'sim.land-queue-isolation')?.data;
    expect(isolation?.inherited).toEqual([]);
    expect(isolation?.observed).toEqual(['path', 'empty', 'long', 'override'].flatMap(input =>
      ['in-process', 'spawn'].map(mode => ({ mode, input, exit: 0, isolated: true, restored: true, untouched: true }))));
  } finally {
    if (previous.queue === undefined) delete process.env.LAND_TRAIN_QUEUE; else process.env.LAND_TRAIN_QUEUE = previous.queue;
    if (previous.lock === undefined) delete process.env.LAND_TRAIN_QUEUE_LOCK; else process.env.LAND_TRAIN_QUEUE_LOCK = previous.lock;
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('repair proof resolves the cell contract to the graph pack', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-queue-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-REPAIR-48544-PROOF', stateRoot: root, runId: 'repair',
      seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
