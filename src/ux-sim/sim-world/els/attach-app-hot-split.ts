// Done when: a split produces one measured receipt after seven days of lower overlap.
// Synthetic overlap snapshots model concurrent changes to the attach controller and layout reporting.
import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-ATTACH-APP-4A3AB0';
const ATTACH_APP = 'src/els/attach-app.ts';
const LAYOUT_REPORT = 'src/els/attach-layout-report.ts';
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

function overlap(day: number, split: boolean): OverlapEdge[] {
  return Array.from({ length: 3 }, (_, pair): OverlapEdge | null => {
    // After extraction, mixed pairs touch separate files. Each file still has one overlapping pair per day.
    const files = split ? [[ATTACH_APP], [LAYOUT_REPORT]][pair] : [ATTACH_APP];
    if (!files) return null;
    return {
      a: `pr:${100 + day * 20 + pair * 2}`,
      b: `pr:${101 + day * 20 + pair * 2}`,
      kind: 'file', level: 'medium', weight: day === 2 && pair === 2 ? 1.23 : 1.22,
      files, symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only',
      basis: 'Synthetic concurrent changes',
    };
  }).filter((edge): edge is OverlapEdge => edge !== null);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Measure seven-day attach-app overlap after extracting client layout reporting',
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
    const registered = io.readRows().find(row => row.kind === 'registered' && row.file === ATTACH_APP);
    if (registered?.kind !== 'registered' || registered.cell !== CELL || registered.days !== 3 ||
        registered.weight !== 10.99 || registered.pairs.length !== 9 || split?.cell !== CELL || split.before !== 10.99) {
      return { ok: false, diff: `Expected the board baseline and split event. Got ${JSON.stringify({ registered, split })}` };
    }

    for (let day = 0; day < 3; day++) {
      edges = overlap(day, true);
      tick(day + 4);
    }
    edges = [];
    const early = tick(9).some(row => row.event === 'measured');
    const receipt = tick(10).find(row => row.event === 'measured');
    tick(11);
    const count = io.readRows().filter(row => row.kind === 'measured' && row.cell === CELL).length;
    const pass = !early && count === 1 && receipt?.ok === true && receipt.cell === CELL && receipt.file === ATTACH_APP &&
      receipt.before === 10.99 && receipt.after === 3.66 && receipt.decreased === true;
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, early, count, receipt });
    return pass ? { ok: true } : { ok: false, diff: `Expected one 10.99 to 3.66 measurement after seven days. Got ${JSON.stringify({ early, count, receipt })}` };
  },
}];
