// Synthetic overlap snapshots model provider-stream and tool-wire changes landing independently after the split.
import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-LLM-9D1147';
const FACADE = 'src/llm.ts';
const WIRE = 'src/llm/openai-tool-wire.ts';
const DAY = 86_400_000;

function snapshot(day: number, split: boolean): OverlapEdge[] {
  const count = day === 2 ? 10 : 9;
  return Array.from({ length: count }, (_, pair): OverlapEdge | null => {
    // One streaming pair and one serializer pair still share a file. The other pairs span the two concerns.
    if (split && pair > 1) return null;
    return {
      a: `stream-or-wire:${day}:${pair}:a`, b: `stream-or-wire:${day}:${pair}:b`,
      kind: 'file', level: 'medium', weight: day === 2 && pair === 9 ? 1.05 : 0.8,
      files: [split && pair === 1 ? WIRE : FACADE], symbols: [], concepts: [],
      conflict: null, clash: false, next: 'record-only', basis: 'Synthetic concurrent changes',
    };
  }).filter((edge): edge is OverlapEdge => edge !== null);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Measure seven-day LLM overlap after extracting OpenAI tool serialization',
  async run({ universeRoot, recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let splitLanded = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: cell => splitLanded && cell === CELL,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
    };
    const tick = (day: number, next: OverlapEdge[] = []) => {
      edges = next;
      return hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1) + day * DAY));
    };

    for (let day = 0; day < 3; day++) tick(day, snapshot(day, false));
    const registered = io.readRows().find(row => row.kind === 'registered' && row.cell === CELL);
    splitLanded = true;
    tick(3);
    for (let day = 0; day < 3; day++) tick(day + 4, snapshot(day, true));
    const early = tick(9).some(row => row.event === 'measured');
    const receipt = tick(10).find(row => row.event === 'measured' && row.cell === CELL);
    tick(11);
    const count = io.readRows().filter(row => row.kind === 'measured' && row.cell === CELL).length;
    const pass = registered?.kind === 'registered' && registered.days === 3 && registered.pairs.length === 28 &&
      !early && count === 1 && receipt?.ok === true && receipt.file === FACADE &&
      receipt.before === 22.65 && receipt.after === 2.4 && receipt.decreased === true;
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, early, count, receipt });
    return pass ? { ok: true } : { ok: false, diff: 'Expected one 22.65 to 2.4 measurement after seven days.' };
  },
}];
