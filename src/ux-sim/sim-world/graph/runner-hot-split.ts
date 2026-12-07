import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-RUNNER-6A0F28';
const RUNNER = 'src/graph-runner/runner.ts';
const EXTRACTED = ['state-store', 'resume', 'handler-call'];
const START = Date.parse('2026-12-01T00:00:00Z');
const DAY_MS = 86_400_000;

function overlapSample(day: number, runnerPairs: number): OverlapEdge[] {
  // Each of the three samples has 56 distinct pairs weighing 45.87 in total.
  return Array.from({ length: 56 }, (_, index) => ({
    a: `runner:${day}:${index}:a`,
    b: `runner:${day}:${index}:b`,
    kind: 'file',
    level: 'medium',
    weight: index === 55 ? 0.77 : 0.82,
    files: [index < runnerPairs ? RUNNER : `src/graph-runner/runner/${EXTRACTED[day]}.ts`],
    symbols: [],
    concepts: [],
    conflict: null,
    clash: false,
    next: 'record-only',
    basis: 'Synthetic graph runner feature overlap',
  }));
}

export const runnerHotSplit: SimWorldScenario = {
  id: CELL,
  title: 'Runner overlap decreases after extracted concerns move to their own modules',
  async run(ctx) {
    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let edges: OverlapEdge[] = [];
    let landed = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => rows.slice(),
      append: row => { rows.push(row); },
      addCell: () => {},
      cellDone: cell => landed && cell === CELL,
      log: (event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number, sample: OverlapEdge[] = []) => {
      edges = sample;
      return hotSplitTick(io, policy, new Date(START + day * DAY_MS));
    };

    tick(0, overlapSample(0, 56));
    tick(1, overlapSample(1, 56));
    const registered = tick(2, overlapSample(2, 56)).find(receipt => receipt.event === 'registered');
    landed = true;
    const splitDay = 3;
    const split = tick(splitDay).find(receipt => receipt.event === 'split');
    tick(4, overlapSample(0, 21));
    tick(5, overlapSample(1, 21));
    tick(6, overlapSample(2, 0));
    const measurementDay = splitDay + policy.windowDays;
    const early = tick(measurementDay - 1).some(receipt => receipt.event === 'measured');
    const measured = tick(measurementDay).find(receipt => receipt.event === 'measured');
    const repeated = tick(measurementDay + 1).some(receipt => receipt.event === 'measured');

    const ok = registered?.cell === CELL && registered.weight === 137.61 && registered.days === 3
      && registered.pairs?.length === 168 && split?.cell === CELL && split.before === 137.61
      && measured?.cell === CELL && measured.before === 137.61 && measured.after === 34.44
      && measured.ok && measured.decreased && !early && !repeated;
    return ok ? { ok: true } : {
      ok: false,
      reason: 'Expected one decreased runner overlap measurement after seven days',
      diff: JSON.stringify({ registered, split, early, measured, repeated }),
    };
  },
};

export const simWorldScenarios = [runnerHotSplit];
