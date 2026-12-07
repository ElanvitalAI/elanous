import {
  appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo,
} from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-CONDUCTOR-352650';
const CONDUCTOR = 'docs/conductor/CONDUCTOR.md';
const ARCHIVE = 'docs/conductor/CONDUCTOR-ROADMAP-ARCHIVE.md';
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1);

function sharedEdges(day: number, split: boolean): OverlapEdge[] {
  // After the split, only one pair per topic still shares a file.
  const count = split ? 2 : day === 2 ? 22 : 23;
  // Before the split, 67 pairs at 0.283 and one at 0.309 share the conductor document.
  return Array.from({ length: count }, (_, offset) => ({
    a: `feature:${day}:${offset}:a`,
    b: `feature:${day}:${offset}:b`,
    kind: 'file',
    level: 'medium',
    weight: day === 2 && offset === 21 ? 0.309 : 0.283,
    files: [split && offset === 1 ? ARCHIVE : CONDUCTOR],
    concepts: [],
    symbols: [],
    conflict: null,
    clash: false,
    next: 'record-only',
    basis: 'Synthetic conductor and archive edits',
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Splitting the conductor roadmap reduces its seven-day overlap weight',
  async run(ctx) {
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let done = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(ctx.universeRoot),
      append: row => appendHotSplitRow(ctx.universeRoot, row),
      addCell: cell => ctx.recorder.event('cell-registered', { id: cell.id }),
      cellDone: cell => cell === CELL && done,
      log: (event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number, snapshot: OverlapEdge[] = []) => {
      edges = snapshot;
      return hotSplitTick(io, policy, new Date(START + day * DAY_MS));
    };

    for (let day = 0; day < 3; day++) tick(day, sharedEdges(day, false));
    const registered = io.readRows().find(row => row.kind === 'registered' && row.cell === CELL);
    if (registered?.kind !== 'registered' || registered.weight !== 19.27 ||
        registered.days !== 3 || registered.pairs.length !== 68) {
      return { ok: false, reason: 'The synthetic baseline differs from the board cell', diff: JSON.stringify(registered ?? null) };
    }

    done = true;
    const split = tick(3).find(receipt => receipt.event === 'split' && receipt.cell === CELL);
    for (let day = 0; day < 3; day++) tick(day + 4, sharedEdges(day, true));
    const premature = tick(9).some(receipt => receipt.event === 'measured');
    const measured = tick(10).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    const repeated = tick(11).some(receipt => receipt.event === 'measured');
    if (!split?.ok || split.before !== 19.27 || premature || repeated || !measured?.ok ||
        measured.file !== CONDUCTOR || measured.before !== 19.27 ||
        measured.after !== 0.849 || !measured.decreased) {
      return {
        ok: false,
        reason: 'The split did not produce one decrease receipt after seven days',
        diff: JSON.stringify({ split, premature, measured, repeated }),
      };
    }
    return { ok: true };
  },
}];
