import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-GRAPH-YAML-8B3610';
const HOT = 'src/self-implement/graph-yaml.ts';
const LAND_POLICY = 'src/self-implement/graph-yaml-land-policy.ts';
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

/** Replay seven synthetic pairs across three days, moving policy-only pairs to their own file. */
function edgesFor(day: number, split: boolean): OverlapEdge[] {
  return Array.from({ length: 7 }, (_, pair) => ({
    a: `feature:${pair}:a`, b: `feature:${pair}:b`, kind: 'file', level: 'medium',
    weight: pair === 6 ? (day === 2 ? 0.784 : 0.783) : 0.7,
    files: [split && pair > 0 ? LAND_POLICY : HOT],
    concepts: [], symbols: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic shared file',
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Graph YAML split reduces seven-day overlap and records the measurement',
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
    if (registered?.kind !== 'registered' || registered.weight !== 14.95 || registered.days !== 3 || registered.pairs.length !== 7) {
      return {
        ok: false, reason: 'Synthetic overlap did not reproduce the cell baseline',
        diff: JSON.stringify({ expected: { weight: 14.95, days: 3, pairs: 7 }, registered }),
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
    if (split?.before !== 14.95 || premature || measured?.file !== HOT || !measured.ok ||
        measured.before !== 14.95 || measured.after !== 2.1 || !measured.decreased) {
      return { ok: false, reason: 'Missing seven-day decrease receipt', diff: JSON.stringify({ split, premature, measured }) };
    }
    return { ok: true };
  },
}];
