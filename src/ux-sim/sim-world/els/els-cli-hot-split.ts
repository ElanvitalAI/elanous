// Done when: a split produces one measured receipt after seven days of lower overlap.
// Synthetic overlap snapshots model concurrent changes to the router and popup terminal commands.
import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-ELS-CLI-54E0C1';
const ROUTER = 'src/cli/els-cli.ts';
const POPUP_TERMINAL = 'src/cli/els-popup-terminal-cli.ts';
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

function overlap(day: number, split: boolean): OverlapEdge[] {
  const pairCounts = [7, 7, 6];
  return Array.from({ length: pairCounts[day]! }, (_, pair): OverlapEdge | null => {
    // After extraction, mixed pairs touch separate files. Each file still has one overlapping pair per day.
    const files = split ? [[ROUTER], [POPUP_TERMINAL]][pair] : [ROUTER];
    if (!files) return null;
    return {
      a: `pr:${100 + day * 20 + pair * 2}`,
      b: `pr:${101 + day * 20 + pair * 2}`,
      kind: 'file', level: 'medium', weight: day === 2 && pair === 5 ? 0.435 : 0.425,
      files, symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only',
      basis: 'Synthetic concurrent changes',
    };
  }).filter((edge): edge is OverlapEdge => edge !== null);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Measure seven-day ELS CLI overlap after extracting popup terminal commands',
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
    const registered = io.readRows().find(row => row.kind === 'registered' && row.file === ROUTER);
    if (registered?.kind !== 'registered' || registered.cell !== CELL || registered.days !== 3 ||
        registered.weight !== 8.51 || registered.pairs.length !== 20 || split?.cell !== CELL || split.before !== 8.51) {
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
    const pass = !early && count === 1 && receipt?.ok === true && receipt.cell === CELL && receipt.file === ROUTER &&
      receipt.before === 8.51 && receipt.after === 1.275 && receipt.decreased === true;
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, early, count, receipt });
    return pass ? { ok: true } : { ok: false, diff: `Expected one 8.51 to 1.275 measurement after seven days. Got ${JSON.stringify({ early, count, receipt })}` };
  },
}];
