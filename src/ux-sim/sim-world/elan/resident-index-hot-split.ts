import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

export const CELL = 'HOT-FILE-SPLIT-INDEX-3F9AC9';
export const INDEX = 'src/kit/elan-resident/index.ts';
const SPEC = 'src/kit/elan-resident/spec.ts';
const BASELINE = 5.59;
const START = Date.UTC(2026, 11, 1);
const DAY = 86_400_000;

interface SyntheticPair {
  readonly weight: number;
  readonly destination: typeof INDEX | typeof SPEC;
}

// Three days of concurrent changes. Configuration pairs share only the new
// module after extraction. The organs pair still overlaps in index.ts.
const PAIRS: readonly (readonly SyntheticPair[])[] = [
  [{ weight: 1.09, destination: INDEX }, { weight: 1.1, destination: SPEC }],
  [{ weight: 1.1, destination: SPEC }, { weight: 1.1, destination: SPEC }],
  [{ weight: 1.2, destination: SPEC }],
];

function overlap(pairs: readonly SyntheticPair[], day: number, split: boolean): OverlapEdge[] {
  return pairs.map(({ weight, destination }, pair) => ({
    a: `feature:${day}-${pair}-a`, b: `feature:${day}-${pair}-b`,
    kind: 'file', level: 'medium', weight, files: [split ? destination : INDEX],
    symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only',
    basis: 'Synthetic concurrent resident changes',
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Measure seven-day resident index overlap after extracting configuration parsing',
  async run({ recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let complete = false;
    let edges: OverlapEdge[] = [];
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => rows.slice(),
      append: row => { rows.push(row); },
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: cell => complete && cell === CELL,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY));
    const sample = (firstDay: number, split: boolean) => {
      PAIRS.forEach((pairs, day) => {
        edges = overlap(pairs, day, split);
        tick(firstDay + day);
      });
      edges = [];
    };

    sample(0, false);
    const registration = rows.find(row => row.kind === 'registered' && row.cell === CELL);
    complete = true;
    const split = tick(3).find(row => row.event === 'split' && row.cell === CELL);
    sample(4, true);

    const measurementDay = 3 + policy.windowDays;
    tick(measurementDay - 1);
    const early = rows.some(row => row.kind === 'measured' && row.cell === CELL);
    tick(measurementDay);
    tick(measurementDay + 1);
    const receipts = rows.filter(row => row.kind === 'measured' && row.cell === CELL);
    const receipt = receipts[0];
    const pass = policy.windowDays === 7 && registration?.kind === 'registered' &&
      registration.weight === BASELINE && registration.days === 3 && registration.pairs.length === 5 &&
      split?.ok === true && split.before === BASELINE && !early && receipts.length === 1 &&
      receipt?.kind === 'measured' && receipt.file === INDEX && receipt.before === BASELINE &&
      receipt.after === 1.09 && receipt.decreased;
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, early, receipt });
    return pass ? { ok: true } : {
      ok: false, diff: JSON.stringify({ registration, split, early, receipts }),
    };
  },
}];
