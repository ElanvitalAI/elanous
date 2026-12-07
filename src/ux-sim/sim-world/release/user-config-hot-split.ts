import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'HOT-FILE-SPLIT-USER-CONFIG-84EDB7';
const config = 'src/user-config.ts';
const rotation = 'src/user-config/rotation.ts';

function overlap(pair: number, files: string[], weight: number): OverlapEdge {
  return {
    a: 'shared-feature', b: `feature-${pair}`, files, weight,
    kind: 'file', level: 'medium', symbols: [], concepts: [],
    conflict: null, clash: false, next: 'record-only', basis: 'Synthetic shared file',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Provider rotation extraction reduces user-config overlap over a synthetic seven-day window',
  async run({ recorder }) {
    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let edges: OverlapEdge[] = [];
    let done = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => rows.slice(),
      append: row => { rows.push(row); },
      addCell: generated => recorder.event('hot-split-cell', { id: generated.id }),
      cellDone: id => done && id === cell,
      log: (event, data) => recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number, next: OverlapEdge[] = []) => {
      edges = next;
      return hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1 + day)));
    };

    const baseline = Array.from({ length: 23 }, (_, i) => overlap(i, [config], i === 22 ? 0.39 : 0.6));
    tick(0, baseline.slice(0, 8));
    tick(1, baseline.slice(8, 16));
    const registration = tick(2, baseline.slice(16)).find(row => row.event === 'registered');
    done = true;
    const split = tick(3).find(row => row.event === 'split');

    // Rotation-only pairs now share the rotation path. Two pairs still share config.
    tick(4, [overlap(0, [rotation], 0.6), overlap(1, [config], 0.6)]);
    tick(10, [overlap(2, [config], 0.6)]);
    tick(11, [overlap(3, [config], 0.6)]); // Outside the seven-day window.
    const measured = rows.filter(row => row.kind === 'measured');

    const ok = registration?.cell === cell && registration.weight === 13.59 &&
      registration.days === 3 && registration.pairs?.length === 23 &&
      split?.cell === cell && split.before === 13.59 &&
      measured.length === 1 && measured[0]?.cell === cell &&
      measured[0].file === config && measured[0].at === new Date(Date.UTC(2026, 11, 11)).toISOString() &&
      measured[0].before === 13.59 && measured[0].after === 1.2 && measured[0].decreased;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ registration, split, measured }) };
  },
}];
