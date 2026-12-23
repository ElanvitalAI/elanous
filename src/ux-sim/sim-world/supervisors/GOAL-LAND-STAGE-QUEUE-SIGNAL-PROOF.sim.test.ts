import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { liveStageSlotsPolicy, readStageSignals, recordStageSignal } from '../../../kit/stage-slots/live.js';
import { stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { resolve } from 'node:path';

const packRoot = resolve(import.meta.dir, '../../worlds');
for (const seed of [1, 2, 3, 4, 5]) test(`overlap supervisor scene seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'overlap-proof-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'LAND-OVERLAP-ASKS-ONCE', seed,
      engine: 'both', expectFile: join(packRoot, 'expect/supervisors/land-overlap-asks-once.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);

test('train queue publishes demand to the real allocator, including empty queue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-demand-'));
  try {
    const path = join(dir, 'signals.jsonl');
    const policy = liveStageSlotsPolicy();
    const trainPolicy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const land = policy.stages.land!;
    const room = 100; // Synthetic room exceeds the queue.
    const hosts = [{ host: 'sim', ok: true, why: 'synthetic', capacity: room, active: 0, ncpu: room, load1: 0 }];
    let rows: QueueLine[] = Array.from({ length: 12 }, (_, i) => ({ pr: i + 1, note: '' }));
    let now = Date.parse('2026-12-21T02:00:00Z');
    const publish = (waiting: number, oldestWaitMinutes: number | null, at: number) => {
      expect(recordStageSignal({ at: new Date(at).toISOString(), stage: 'land', source: 'train', waiting, cap: land.start, done: 0, refused: {}, oldestWaitMinutes }, { path, keepRows: policy.signalsKeepRows })).toBe(true);
    };
    const tick = async () => serveQueue({
      queue: { read: () => rows, take: () => {}, requeue: () => {} },
      resolve: async () => ({ cars: [], skipped: [] }),
      runTrain: async () => { throw new Error('unexpected train'); },
      ledger: () => {}, wait: async () => {}, stop: () => true, now: () => now,
      compositionHold: () => ({ reason: 'synthetic hold' }), publishDemand: publish,
    }, trainPolicy);
    await tick();
    const a = stageSlotsTick({ now, policy, signalRows: readStageSignals(path), prev: null, hosts, ghShareLeft: 1 });
    const first = a.snapshot.stages.land as { queueDepth?: number; cap: number };
    expect(first.queueDepth).toBe(12);
    expect(first.cap).toBeGreaterThan(land.floor);
    expect(first.cap).toBeLessThanOrEqual(land.ceiling);
    rows = []; now += 60_000;
    await tick();
    const b = stageSlotsTick({ now, policy, signalRows: readStageSignals(path), prev: a.snapshot, hosts, ghShareLeft: 1 });
    const second = b.snapshot.stages.land as { queueDepth?: number; cap: number };
    expect(second.queueDepth).toBe(0);
    expect(second.cap).toBe(first.cap);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
