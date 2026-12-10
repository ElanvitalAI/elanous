import { describe, expect, test } from 'bun:test';
import { partitionLandCandidates, runLandBatchTrain, type LandBatchCandidate } from './land-batch-train.js';
import type { TrainObservation } from './merge-train.js';

// Source: 내부 문서 `RFC-train-manager-loop-agent` — batch cap 4.
const MAX_BATCH = 4;

const shaFor = (n: number): string => n.toString(16).padStart(40, '0');
const makePr = (number: number, files: string[], extra: Partial<LandBatchCandidate & { ready?: boolean }> = {}) => ({
  number,
  head: shaFor(number),
  files,
  ...extra,
});

function createPorts(opts: { failing?: ReadonlySet<number>; landFails?: ReadonlySet<number>; landThrows?: ReadonlySet<number> } = {}) {
  const gates: number[][] = [];
  const landed: number[] = [];
  const observations: TrainObservation[] = [];
  return {
    gates,
    landed,
    observations,
    ports: {
      integrate: (group: readonly { number: number }[]) => ({
        commitSha: shaFor(group.reduce((acc, item) => acc * 31 + item.number, 7) % 0xffffff),
        conflicts: [],
      }),
      gate: (_sha: string, numbers: number[]) => {
        gates.push([...numbers]);
        return numbers.some(n => opts.failing?.has(n)) ? 'fail' as const : 'pass' as const;
      },
      land: (pr: LandBatchCandidate) => {
        if (opts.landThrows?.has(pr.number)) throw new Error(`merge conflict on #${pr.number}`);
        if (opts.landFails?.has(pr.number)) return false;
        landed.push(pr.number);
        return true;
      },
      observe: (obs: TrainObservation) => { observations.push(obs); },
    },
  };
}

describe('LAND-TRAIN-BATCH-RESTORE-1 · land-batch-train orchestration', () => {
  test('partitionLandCandidates excludes not-ready, review-pending, and held PRs and rejects duplicates', () => {
    const out = partitionLandCandidates([
      makePr(10, ['src/a.ts'], { ready: false }),
      makePr(11, ['src/b.ts'], { reviewPending: true }),
      makePr(12, ['src/c.ts'], { hold: true }),
      makePr(13, ['src/d.ts'], { serialPin: true }),
      makePr(14, ['src/e.ts']),
    ]);

    expect(out.excluded).toEqual([
      { number: 10, reason: 'not-ready' },
      { number: 11, reason: 'review-pending' },
      { number: 12, reason: 'hold' },
    ]);
    expect(out.serial.map(p => p.number)).toEqual([13]);
    expect(out.rest.map(p => p.number)).toEqual([14]);
    expect(() => partitionLandCandidates([makePr(14, ['src/a.ts']), makePr(14, ['src/b.ts'])])).toThrow('duplicate PR: 14');
  });

  test('runs serial pins before batch, runs one merged gate for disjoint batch, and defers file overlaps', async () => {
    const { ports, gates, landed } = createPorts();
    const res = await runLandBatchTrain([
      makePr(101, ['src/shared.ts']),
      makePr(102, ['src/b.ts'], { reviewPending: true }),
      makePr(103, ['src/serial.md'], { serialPin: true }),
      makePr(104, ['src/shared.ts', 'src/overlap.ts']),
      makePr(105, ['src/c.ts']),
      makePr(106, ['src/d.ts'], { hold: true }),
      makePr(107, ['src/e.ts']),
    ], ports, { maxBatch: MAX_BATCH });

    expect(res.excluded).toEqual([
      { number: 102, reason: 'review-pending' },
      { number: 106, reason: 'hold' },
    ]);
    expect(res.serial).toEqual([103]);
    expect(res.batch).toEqual([101, 105, 107]);
    expect(res.deferred).toEqual([{ number: 104, reason: 'overlap', with: [101] }]);
    expect(gates).toEqual([[103], [101, 105, 107]]);
    expect(landed).toEqual([103, 101, 105, 107]);
    expect(res.landed.map(l => [l.number, l.lane, l.landed])).toEqual([
      [103, 'serial', true],
      [101, 'batch', true],
      [105, 'batch', true],
      [107, 'batch', true],
    ]);
  });

  test('bisects failing batch and lands passing PRs in input order without landing culprit', async () => {
    const { ports, gates, landed, observations } = createPorts({ failing: new Set([203]) });
    const res = await runLandBatchTrain([
      makePr(201, ['src/f1.ts']),
      makePr(202, ['src/f2.ts']),
      makePr(203, ['src/f3.ts']),
      makePr(204, ['src/f4.ts']),
    ], ports, { maxBatch: MAX_BATCH });

    expect(gates).toEqual([
      [201, 202, 203, 204],
      [201, 202],
      [203, 204],
      [203],
      [204],
    ]);
    expect(landed).toEqual([201, 202, 204]);
    expect(res.verdicts.find(v => v.number === 203)?.verdict).toBe('fail');
    expect(observations[0]?.culprits).toEqual([203]);
  });

  test('halts the rest of the tick when a serial or batch land step fails or throws', async () => {
    const serialFail = createPorts({ landThrows: new Set([301]) });
    const serialRes = await runLandBatchTrain([
      makePr(301, ['src/s1.ts'], { serialPin: true }),
      makePr(302, ['src/s2.ts'], { serialPin: true }),
      makePr(303, ['src/b1.ts']),
    ], serialFail.ports, { maxBatch: MAX_BATCH });

    expect(serialFail.gates).toEqual([[301]]);
    expect(serialFail.landed).toEqual([]);
    expect(serialRes.batch).toEqual([]);
    expect(serialRes.landed).toEqual([
      { number: 301, landed: false, lane: 'serial', error: 'merge conflict on #301' },
    ]);

    const batchFail = createPorts({ landFails: new Set([402]) });
    const batchRes = await runLandBatchTrain([
      makePr(401, ['src/b1.ts']),
      makePr(402, ['src/b2.ts']),
      makePr(403, ['src/b3.ts']),
    ], batchFail.ports, { maxBatch: MAX_BATCH });

    expect(batchFail.landed).toEqual([401]);
    expect(batchRes.landed).toEqual([
      { number: 401, landed: true, lane: 'batch' },
      { number: 402, landed: false, lane: 'batch' },
    ]);
  });
});
