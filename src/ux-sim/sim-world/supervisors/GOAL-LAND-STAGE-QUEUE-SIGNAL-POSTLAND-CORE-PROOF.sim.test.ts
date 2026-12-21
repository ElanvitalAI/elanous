import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue } from '../../../land-graph/train/queue.js';
import { liveStageSlotsPolicy, readStageSignals, recordStageSignal } from '../../../kit/stage-slots/live.js';
import { carriedSignalOf, stageSignals, stageSlotsTick, type StageSlotsSnapshotLand } from '../../../kit/stage-slots/index.js';

import { MINUTE_MS as minute } from '../../../kit/kpi/index.js';
const shipped = liveStageSlotsPolicy();
const trainPolicy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));

for (const seed of [0, 2]) test(`land and train keep independent pressure and liveness (seed ${seed})`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-pressure-'));
  try {
    const path = join(dir, 'signals.jsonl');
    const land = shipped.stages.land!;
    const size = land.start * 4;
    const hosts = [{ host: dir, ok: true, why: 'synthetic', capacity: size * 4, active: 0, ncpu: size * 4, load1: 0 }];
    let now = Date.parse('2026-12-21T03:00:00Z');
    const row = (waiting: number, at = now) => ({
      stage: 'land', at: new Date(at).toISOString(), waiting, cap: land.start, done: 0, refused: {},
    });
    const train = (waiting: number, at = now) => ({ ...row(waiting, at), source: 'train' });
    const tick = (signalRows: unknown[], prev: unknown = null, policy = shipped, ghShareLeft = 1) =>
      stageSlotsTick({ now, policy, signalRows, prev, hosts, ghShareLeft }).snapshot.stages.land as StageSlotsSnapshotLand;
    const backlog = [row(size, now - land.sustainMin * minute), row(size)];
    const alone = tick(backlog);
    expect(alone.cap).toBeGreaterThan(land.start);
    const mixed = seed ? [train(seed), ...backlog] : [...backlog, train(seed)];
    expect(tick(mixed).cap).toBe(alone.cap);
    expect(carriedSignalOf(mixed, 'land', new Date(now), 'busy')?.waiting).toBe(size);

    // Exercise a fixed step as well as the shipped proportional rule.
    const policy = { ...shipped, stages: { ...shipped.stages, land: { ...land, stepUp: 1 } } };
    const raised = tick([train(size)], null, policy);
    expect(raised.silence.incident).toBe(true);
    expect(raised.cap).toBe(land.start + 1);
    expect(tick([train(size)]).cap).toBe(Math.ceil(size / land.waitPerSlotUp));
    expect(tick([train(size)], null, policy, 0).cap).toBe(land.start);
    expect(tick([train(size, now - land.signalMaxAgeMin * minute - 1)]).cap).toBe(land.start);
    const loss = { ...row(0), refused: { [land.conflictClasses[0]!]: land.conflictMinAttempts } };
    expect(tick([loss, train(size)]).cap).toBeLessThan(land.start);
    const prev = { stages: { land: raised } };
    now += land.cooldownMin * minute - 1;
    const held = tick([row(0), train(size)], prev, policy);
    expect(held.blocked).toBe('cooldown');
    expect(held.changedAt).toBe(raised.changedAt);
    expect(held.cap).toBe(raised.cap);
    now++;
    expect(tick([train(size), row(0)], prev, policy).cap).toBe(raised.cap + 1);

    // Each run settles before the next pick. Inspect the persisted signal *inside* resolve.
    const start = now;
    const ttl = land.signalMaxAgeMin * minute;
    const queue = [1, 2, 3, 4].map(pr => ({ pr, note: '' }));
    const reads: number[] = [];
    const result = await serveQueue({
      now: () => now, stop: () => true, wait: async () => {}, ledger: () => {},
      queue: {
        read: () => queue, requeue: lines => { if (lines.length) throw new Error('unexpected requeue'); },
        take: prs => { for (const pr of prs) queue.splice(queue.findIndex(q => q.pr === pr), 1); },
      },
      publishDemand(waiting, oldestWaitMinutes, at) {
        recordStageSignal({ ...train(waiting, at), oldestWaitMinutes }, { path, keepRows: shipped.signalsKeepRows });
      },
      async resolve(prs) {
        const latest = stageSignals(readStageSignals(path), 'land').at(-1);
        if (now - start > ttl && latest && now - latest.at <= ttl) reads.push(latest.waiting);
        return { cars: prs.map(pr => ({ pr, head: String(pr).padStart(40, '0'), files: [pr + '.ts'],
          changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] };
      },
      async runTrain(cars) {
        now += ttl / 2;
        return { ...emptyTrainResult(), status: 'done', landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 1 })) };
      },
    }, { ...trainPolicy, train: { ...trainPolicy.train, minCars: 1, maxCars: 1 } });
    expect(result.landed).toHaveLength(4);
    expect(reads).toContain(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
