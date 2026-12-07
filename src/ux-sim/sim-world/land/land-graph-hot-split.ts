import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import {
  appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows,
  type HotSplitIo,
} from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-LAND-GRAPH-CLI-C0C3B2';
const cli = 'src/cli/land-graph-cli.ts';
const evidence = 'src/land-graph/receipt-evidence.ts';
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
  title: 'Land CLI split produces a lower seven-day overlap weight in the synthetic window',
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

    // 37 distinct pairs in three days. The last pair brings the baseline to 15.35.
    const baseline = Array.from({ length: 37 }, (_, i) => overlap(i + 1, cli, i === 36 ? 0.95 : 0.4));
    tick(0, baseline.slice(0, 12));
    tick(1, baseline.slice(12, 24));
    const registered = tick(2, baseline.slice(24)).find(r => r.event === 'registered');
    done = true;
    const split = tick(3).find(r => r.event === 'split');

    // Receipt work now overlaps on its own path. One CLI pair still overlaps.
    tick(4, [overlap(1, evidence, 0.4), overlap(2, cli, 0.4)]);
    const early = tick(9).some(r => r.event === 'measured');
    const measured = tick(10).find(r => r.event === 'measured');
    const repeated = tick(11).some(r => r.event === 'measured');

    const ok = registered?.cell === cell && registered.weight === 15.35 &&
      registered.days === 3 && registered.pairs?.length === 37 &&
      split?.cell === cell && split.before === 15.35 &&
      !early && !repeated && measured?.ok === true && measured.cell === cell &&
      measured.file === cli && measured.before === 15.35 && measured.after === 0.4 && measured.decreased === true;
    return ok ? { ok: true } : {
      ok: false,
      diff: JSON.stringify({ registered, split, early, measured, repeated }),
    };
  },
}];
