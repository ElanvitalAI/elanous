import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import {
  appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows,
  type HotSplitIo,
} from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-RED-RECEIPT-736136';
const receipt = 'src/land-graph/red-receipt.ts';
const autopsy = 'src/land-graph/refusal-deaths.ts';
const dayMs = 86_400_000;

function overlap(pair: number, file: string, weight: number): OverlapEdge {
  return {
    a: 'feature-0', b: `feature-${pair}`, files: [file], weight,
    kind: 'file', level: 'medium', symbols: [], concepts: [],
    conflict: null, clash: false, next: 'record-only', basis: 'Synthetic shared file',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'RED receipt split produces a lower seven-day overlap weight in the synthetic window',
  async run({ universeRoot, recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: readonly OverlapEdge[] = [];
    let done = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: generated => recorder.event('hot-split-cell', { id: generated.id }),
      cellDone: id => done && id === cell,
      log: (event, data) => recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number, next: readonly OverlapEdge[] = []) => {
      edges = next;
      return hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1) + day * dayMs));
    };

    // Twelve distinct feature pairs sum to 15.11 across three days.
    const baseline = Array.from({ length: 12 }, (_, i) => overlap(i + 1, receipt, i === 11 ? 1.36 : 1.25));
    tick(0, baseline.slice(0, 4));
    tick(1, baseline.slice(4, 8));
    const registered = tick(2, baseline.slice(8)).find(r => r.event === 'registered');
    done = true;
    const split = tick(3).find(r => r.event === 'split');

    // Autopsy changes overlap on the extracted path while receipt work retains one pair.
    tick(4, [overlap(1, autopsy, 1.25), overlap(2, receipt, 0.5)]);
    const early = tick(9).some(r => r.event === 'measured');
    const measured = tick(10).find(r => r.event === 'measured');
    const repeated = tick(11).some(r => r.event === 'measured');

    const ok = registered?.cell === cell && registered.weight === 15.11 &&
      registered.days === 3 && registered.pairs?.length === 12 &&
      split?.cell === cell && split.before === 15.11 &&
      !early && !repeated && measured?.ok === true && measured.cell === cell &&
      measured.file === receipt && measured.before === 15.11 && measured.after === 0.5 && measured.decreased === true;
    return ok ? { ok: true } : {
      ok: false,
      diff: JSON.stringify({ registered, split, early, measured, repeated }),
    };
  },
}];
