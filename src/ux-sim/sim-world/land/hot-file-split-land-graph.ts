import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-LAND-GRAPH-0D9AC6';
const HOT = 'src/land-graph/land-graph.ts';
const ORDER = 'src/land-graph/lane-order.ts';
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

/** Replay the same synthetic feature pairs before and after ranking changes move to lane-order. */
function edgesFor(day: number, split: boolean): OverlapEdge[] {
  const first = day * 24;
  const count = day === 2 ? 22 : 24;
  // 69 pairs at 0.60 and one at 0.75 reproduce the board's 42.15 baseline.
  return Array.from({ length: count }, (_, offset) => {
    const pair = first + offset;
    return {
      a: `feature:${pair}:a`, b: `feature:${pair}:b`, kind: 'file', level: 'medium',
      weight: pair === 69 ? 0.75 : 0.60, files: [split && offset > 0 ? ORDER : HOT],
      concepts: [], symbols: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic shared file',
    };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Land graph split reduces seven-day overlap and records the measurement',
  async run(ctx) {
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let green = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(ctx.universeRoot),
      append: row => appendHotSplitRow(ctx.universeRoot, row),
      addCell: cell => ctx.recorder.event('cell-registered', { id: cell.id }),
      cellDone: cell => cell === CELL && green,
      log: (event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY));

    for (let day = 0; day < 3; day++) {
      edges = edgesFor(day, false);
      tick(day);
    }
    const registered = io.readRows().find(row => row.kind === 'registered' && row.cell === CELL);
    if (registered?.kind !== 'registered' || registered.weight !== 42.15 || registered.days !== 3 || registered.pairs.length !== 70) {
      return {
        ok: false, reason: 'Synthetic overlap did not reproduce the cell baseline',
        diff: JSON.stringify({ expected: { weight: 42.15, days: 3, pairs: 70 }, registered }),
      };
    }

    edges = [];
    green = true; // Synthetic board completion triggers the production split event.
    const split = tick(3).find(receipt => receipt.event === 'split' && receipt.cell === CELL);
    for (let day = 0; day < 3; day++) {
      edges = edgesFor(day, true);
      tick(day + 4);
    }
    edges = [];
    const premature = tick(9).some(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    const measured = tick(10).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    if (split?.before !== 42.15 || premature || measured?.file !== HOT || !measured.ok ||
        measured.before !== 42.15 || measured.after !== 1.8 || !measured.decreased) {
      return { ok: false, reason: 'Missing seven-day decrease receipt', diff: JSON.stringify({ split, premature, measured }) };
    }
    return { ok: true };
  },
}];
