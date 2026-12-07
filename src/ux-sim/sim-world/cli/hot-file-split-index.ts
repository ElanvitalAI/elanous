import {
  appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo,
} from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-INDEX-A2A171';
const ENTRY = 'src/index.ts';
const ROOT_SELECTION = 'src/cli/index-root-selection.ts';
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1);

// Replay the same synthetic feature pairs, redirecting root selection changes
// to the extracted module. Two pairs still change the entry point.
function edgesForDay(day: number, split: boolean): OverlapEdge[] {
  const count = day === 2 ? 36 : 38;
  return Array.from({ length: count }, (_, offset) => {
    const pair = day * 38 + offset;
    const staysInEntry = day < 2 && offset === 0;
    return {
      a: `feature:${pair}:a`, b: `feature:${pair}:b`,
      kind: 'file', level: 'medium', weight: pair === 111 ? 0.83 : 0.54,
      files: [split && !staysInEntry ? ROOT_SELECTION : ENTRY],
      concepts: [], symbols: [], conflict: null, clash: false, next: 'record-only',
      basis: 'Synthetic shared file',
    };
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'CLI root selection split reduces seven-day overlap and records the measurement',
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
    const tick = (day: number, map: OverlapEdge[] = []) => {
      edges = map;
      return hotSplitTick(io, policy, new Date(START + day * DAY_MS));
    };

    for (let day = 0; day < 3; day++) tick(day, edgesForDay(day, false));
    const registered = io.readRows().find(row => row.kind === 'registered' && row.cell === CELL);
    if (registered?.kind !== 'registered' || registered.weight !== 60.77 ||
        registered.days !== 3 || registered.pairs.length !== 112) {
      return { ok: false, reason: 'Synthetic overlap did not reproduce the board baseline', diff: JSON.stringify(registered ?? null) };
    }

    green = true;
    const split = tick(3).find(receipt => receipt.event === 'split' && receipt.cell === CELL);
    for (let day = 0; day < 3; day++) tick(day + 4, edgesForDay(day, true));
    const premature = tick(9).some(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    const measured = tick(10).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    const repeated = tick(11).some(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    if (split?.before !== 60.77 || premature || repeated || measured?.file !== ENTRY ||
        !measured.ok || measured.before !== 60.77 || measured.after !== 1.08 || !measured.decreased) {
      return { ok: false, reason: 'Expected one decrease receipt after seven days', diff: JSON.stringify({ split, premature, measured, repeated }) };
    }
    return { ok: true };
  },
}];
