import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-ENTRY-B86EEA';
const ENTRY = 'src/tui/entry.ts';
const DISPATCH = 'src/tui/queued-external-event-dispatch.ts';
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

function overlap(day: number, split: boolean): OverlapEdge[] {
  return Array.from({ length: 14 }, (_, pair): OverlapEdge | null => {
    // Each day has one entry-only pair, six dispatch-only pairs, and seven
    // mixed pairs. After extraction, the mixed pairs no longer share a file.
    if (split && pair >= 7) return null;
    return {
      a: `pr:${day * 28 + pair * 2 + 1}`,
      b: `pr:${day * 28 + pair * 2 + 2}`,
      kind: 'file', level: 'medium', weight: day === 2 && pair === 13 ? 1.13 : 0.86,
      files: [split && pair > 0 ? DISPATCH : ENTRY],
      symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only',
      basis: 'Synthetic concurrent changes',
    };
  }).filter((edge): edge is OverlapEdge => edge !== null);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Measure seven-day TUI entry overlap after extracting queued notice dispatch',
  async run({ universeRoot, recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let green = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: cell => green && cell === CELL,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY));

    for (let day = 0; day < 3; day++) {
      edges = overlap(day, false);
      tick(day);
    }
    edges = [];
    green = true;
    const split = tick(3).find(row => row.event === 'split');
    const registered = io.readRows().find(row => row.kind === 'registered' && row.file === ENTRY);
    if (registered?.kind !== 'registered' || registered.cell !== CELL || registered.days !== 3 ||
        registered.weight !== 36.39 || registered.pairs.length !== 42 || split?.cell !== CELL || split.before !== 36.39) {
      return { ok: false, diff: `Expected the board baseline and split event. Got ${JSON.stringify({ registered, split })}` };
    }

    for (let day = 0; day < 3; day++) {
      edges = overlap(day, true);
      tick(day + 4);
    }
    edges = [];
    const measuredDay = 3 + policy.windowDays;
    const early = tick(measuredDay - 1).some(row => row.event === 'measured');
    const receipt = tick(measuredDay).find(row => row.event === 'measured');
    tick(measuredDay + 1);
    const count = io.readRows().filter(row => row.kind === 'measured' && row.cell === CELL).length;
    const pass = !early && count === 1 && receipt?.ok === true && receipt.cell === CELL && receipt.file === ENTRY &&
      receipt.before === 36.39 && receipt.after === 2.58 && receipt.decreased === true;
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, early, count, receipt });
    return pass ? { ok: true } : { ok: false, diff: `Expected one 36.39 to 2.58 measurement after seven days. Got ${JSON.stringify({ early, count, receipt })}` };
  },
}];
