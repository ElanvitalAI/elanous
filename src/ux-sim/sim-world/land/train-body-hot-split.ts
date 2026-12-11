import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import {
  appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows,
  type HotSplitIo,
} from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-BODY-E2226B';
const body = 'src/land-graph/train/body.ts';
const check = 'src/land-graph/train/check.ts';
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
  title: 'Land train body split produces a lower seven-day overlap weight in the synthetic window',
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

    // Six distinct pairs across three days reproduce the board baseline.
    tick(0, [overlap(1, body, 0.8), overlap(2, body, 0.9)]);
    tick(1, [overlap(3, body, 0.8), overlap(4, body, 0.9)]);
    const registered = tick(2, [overlap(5, body, 0.9), overlap(6, body, 0.99)])
      .find(receipt => receipt.event === 'registered');
    done = true;
    const split = tick(3).find(receipt => receipt.event === 'split');

    // One pair still overlaps on the body. Shard work overlaps on the extracted module.
    tick(4, [overlap(1, check, 0.8), overlap(2, body, 0.9)]);
    const early = tick(9).some(receipt => receipt.event === 'measured');
    const measured = tick(10).find(receipt => receipt.event === 'measured');
    const repeated = tick(11).some(receipt => receipt.event === 'measured');

    const ok = registered?.cell === cell && registered.weight === 5.29 &&
      registered.days === 3 && registered.pairs?.length === 6 &&
      split?.ok === true && split.cell === cell && split.before === 5.29 &&
      !early && !repeated && measured?.ok === true && measured.cell === cell &&
      measured.file === body && measured.before === 5.29 && measured.after === 0.9 && measured.decreased === true;
    return ok ? { ok: true } : {
      ok: false,
      diff: JSON.stringify({ registered, split, early, measured, repeated }),
    };
  },
}];
