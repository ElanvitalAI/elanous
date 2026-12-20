// LAND-TRAIN-BATCH-ZERO — the observed numbers beside the «one-car trains» share in `eln fed kpi` (no verdict · follow-up
// LAND-TRAIN-SUPPLY-VERDICT). 출처: 12-19 09:16–15:16 KST train.jsonl — 35 one-car landed trains · green-intake 39 · busy 43 %.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trainBundleLine } from '../../fed-state/fed-cli.js';
import { trainFlowKpi } from './plan.js';

const NOW = Date.parse('2026-12-19T06:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
const SINCE = NOW - 3_600_000;
type Row = Record<string, unknown>;
/** intake → take at `minAgo` → serve-done `busyMin` later */
const ride = (minAgo: number, prs: number[], busyMin: number): Row[] => [...prs.map((pr) => ({ at: at(minAgo), event: 'train.green-intake', pr })),
  { at: at(minAgo), event: 'train.take', prs }, { at: at(minAgo - busyMin), event: 'train.serve-done', cars: prs }];

describe('trainFlowKpi — observed numbers only', () => {
  test('6 one-car takes · 6 min busy each → 6 takes · 1 car/take · 100 % one-car · 6/h · idle 40 %', () => {
    const rows = [0, 1, 2, 3, 4, 5].flatMap((i) => ride(55 - i * 9, [i + 1], 6));
    expect(trainFlowKpi(rows, SINCE, NOW)).toEqual({ takes: 6, carsPerTake: 1, oneCarTakeShare: 1, greenIntakePerHour: 6, idleShare: 0.4 });
  });
  test('take sizes 1·1·1·1·2 → mean 1.2 · one-car share 0.8 · overlapping trains count once in busy time', () => {
    const rows = [...[1, 2, 3, 4].flatMap((pr, i) => ride(50 - i * 10, [pr], 12)), ...ride(15, [7, 8], 6)];
    // busy: [50,38] [40,28] [30,18] [20,8] ∪ [15,9] = 50→8 = 42 min → idle 18/60
    expect(trainFlowKpi(rows, SINCE, NOW)).toEqual({ takes: 5, carsPerTake: 1.2, oneCarTakeShare: 0.8, greenIntakePerHour: 6, idleShare: 0.3 });
  });
  test('a take with no serve-done yet is busy until now · same-ms rows keep ledger order', () => {
    const T = at(10);
    const rows: Row[] = [{ at: T, event: 'train.serve-done', cars: [9] }, { at: T, event: 'train.take', prs: [9] }];
    // the serve-done row precedes the take (same ms) → it is not this take's end → busy 10 min → idle 50/60
    expect(trainFlowKpi(rows, SINCE, NOW).idleShare).toBe(0.83);
  });
  test('clip both boundaries without counting earlier starts or double counting overlap', () => {
    const first = ride(65, [1], 15);
    expect(trainFlowKpi(first, SINCE, NOW)).toMatchObject({ takes: 0, idleShare: 0.83 });
    const rows = [...first, ...ride(55, [2], 5), ...ride(5, [3], 10)];
    expect(trainFlowKpi(rows, SINCE, NOW)).toMatchObject({ takes: 2, greenIntakePerHour: 2, idleShare: 0.75 });
  });
  test('an unmatched historical take alone gives no window evidence', () => {
    expect(trainFlowKpi([{ at: at(90), event: 'train.take', prs: [1] }], SINCE, NOW)).toEqual({ takes: 0, carsPerTake: null, oneCarTakeShare: null, greenIntakePerHour: 0, idleShare: null });
  });
  test('fed kpi land-train line carries the numbers and sample state without diagnosing supply', () => {
    const dir = mkdtempSync(join(tmpdir(), 'train-flow-'));
    try {
      const file = join(dir, 'train.jsonl');
      writeFileSync(file, `${[0, 1, 2, 3, 4, 5].flatMap((i) => ride(55 - i * 9, [i + 1], 6)).map((r) => JSON.stringify(r)).join('\n')}\n`);
      const out = trainBundleLine(new Date(NOW), 1, file);
      expect(out?.line).toContain('takes 6 · cars per take 1 · one-car takes 100% · green intake 6/h · train idle 40%');
      expect(out?.line).toContain('sample ok');
      expect(out?.line).not.toMatch(/starved|split|lever/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
