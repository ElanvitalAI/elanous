import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

export const PULSE_SPLIT_CELL = 'HOT-FILE-SPLIT-PULSE-656D20';
const PULSE = 'src/guardian-agent/pulse.ts';
const FUEL = 'src/kit/guardian-pulse/pulse-fuel.ts';
const CREDENTIALS = 'src/kit/guardian-pulse/pulse-credentials.ts';
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1);

// Before the split, all changes touch the pulse. Afterwards only changes
// within the same responsibility share a file.
const pairs = [
  [PULSE, PULSE],
  [FUEL, FUEL],
  [CREDENTIALS, CREDENTIALS],
  [FUEL, CREDENTIALS],
] as const;

function overlap(day: number, split: boolean): OverlapEdge[] {
  const weight = day === 2 ? 0.5 : 0.4;
  return pairs.slice(0, day === 2 ? 3 : 4).flatMap(([left, right], pair) => {
    if (split && left !== right) return [];
    const id = (day * pairs.length + pair) * 2;
    return [{
      a: `pr:${id + 1}`, b: `pr:${id + 2}`, kind: 'file', level: 'medium', weight,
      files: [split ? left : PULSE], symbols: [], concepts: [],
      conflict: null, clash: false, next: 'record-only', basis: 'Synthetic concurrent changes',
    }];
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: PULSE_SPLIT_CELL,
  title: 'Measure seven-day Guardian pulse overlap after separating fuel and credentials',
  async run({ universeRoot, recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let green = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: cell => green && cell === PULSE_SPLIT_CELL,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY_MS));

    for (let day = 0; day < 3; day++) {
      edges = overlap(day, false);
      tick(day);
    }
    const registration = io.readRows().find(row => row.kind === 'registered' && row.file === PULSE);
    edges = [];
    green = true;
    const split = tick(3).find(row => row.event === 'split');
    if (registration?.kind !== 'registered' || registration.cell !== PULSE_SPLIT_CELL ||
        registration.days !== 3 || registration.pairs.length !== 11 || registration.weight !== 4.7 ||
        split?.ok !== true || split.cell !== PULSE_SPLIT_CELL || split.before !== 4.7) {
      return { ok: false, diff: `Expected the board baseline and successful split. Got ${JSON.stringify({ registration, split })}` };
    }

    for (let day = 0; day < 3; day++) {
      edges = overlap(day, true);
      tick(day + 4);
    }
    edges = [];
    const early = tick(9).some(row => row.event === 'measured');
    const receipt = tick(10).find(row => row.event === 'measured');
    tick(11);
    const count = io.readRows().filter(row => row.kind === 'measured' && row.cell === PULSE_SPLIT_CELL).length;
    const pass = !early && count === 1 && receipt?.ok === true && receipt.cell === PULSE_SPLIT_CELL &&
      receipt.file === PULSE && receipt.before === 4.7 && receipt.after === 1.3 && receipt.decreased === true;
    recorder.event('done-when', { cell: PULSE_SPLIT_CELL, synthetic: true, pass, early, count, receipt });
    return pass ? { ok: true } : { ok: false, diff: `Expected one 4.70 to 1.30 measurement after seven days. Got ${JSON.stringify({ early, count, receipt })}` };
  },
}];
