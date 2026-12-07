// Done-when: a seven-day post-split window records lower fleet child harness overlap than the 2.48 baseline.
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-FLEET-CHILD-HARNESS-6310EA';
const DRIVER = 'src/worker/fleet-child-harness.ts';
const WORKTREE = 'src/worker/fleet-child-harness-worktree.ts';
const DAY = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');

export function runChildHarnessHotSplit(
  log: HotSplitIo['log'],
  distributeWork = true,
) {
  const policy = loadOverlapPolicy().hotFileSplit;
  const rows: HotSplitRow[] = [];
  let complete = false;
  let edges: OverlapEdge[] = [];
  const io: HotSplitIo = {
    readMap: () => ({ nodes: [], edges }),
    readRows: () => rows.slice(),
    append: row => { rows.push(row); },
    addCell: () => {},
    cellDone: cell => complete && cell === CELL,
    log,
  };
  const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY));
  // Three synthetic feature pairs, one per day. Two are worktree concerns and one is driver orchestration.
  const pair = (day: number, file: string, weight: number): OverlapEdge => ({
    a: `feature:${day}:a`, b: `feature:${day}:b`, kind: 'file', level: 'medium', weight, files: [file],
    symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic feature overlap',
  });
  const sample = (day: number, shifted: boolean) => {
    edges = [pair(0, shifted ? WORKTREE : DRIVER, 0.7)];
    tick(day);
    edges = [pair(1, DRIVER, 0.88)];
    tick(day + 1);
    edges = [pair(2, shifted ? WORKTREE : DRIVER, 0.9)];
    return tick(day + 2);
  };
  const registered = sample(0, false).find(receipt => receipt.event === 'registered');
  edges = [];
  complete = true;
  const split = tick(3).find(receipt => receipt.event === 'split');
  sample(4, distributeWork);
  edges = [];
  const early = tick(9).some(receipt => receipt.event === 'measured');
  const measured = tick(10).find(receipt => receipt.event === 'measured');
  const repeated = tick(11).some(receipt => receipt.event === 'measured');
  return { registered, split, early, measured, repeated };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Fleet child harness overlap decreases after worktree concerns move out of the driver',
  async run(ctx) {
    const result = runChildHarnessHotSplit((event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }));
    const { registered, split, early, measured, repeated } = result;
    const ok = registered?.cell === CELL && registered.weight === 2.48 && registered.days === 3
      && registered.pairs?.length === 3 && split?.cell === CELL && split.before === 2.48
      && measured?.ok === true && measured.cell === CELL && measured.file === DRIVER && measured.before === 2.48
      && measured.after === 0.88 && measured.decreased === true && !early && !repeated;
    return ok ? { ok: true } : { ok: false, reason: 'Expected one measured decrease after a full seven-day window', diff: JSON.stringify(result) };
  },
}];
