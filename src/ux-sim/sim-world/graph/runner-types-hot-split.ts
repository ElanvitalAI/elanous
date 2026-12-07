import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-RUNNER-TYPES-89D151';
const CORE = 'src/graph-runner/runner-types.ts';
const ADAPTIVE = 'src/graph-runner/runner-adaptive-types.ts';
const RELEASE = 'src/graph-runner/runner-release-types.ts';
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1);

// Synthetic pairs model edits to the extracted contracts and one remaining core overlap.
const samples = [
  [['subscriptions', ADAPTIVE, 0.65], ['adaptive-skip', ADAPTIVE, 0.60], ['gate-rerun', RELEASE, 0.70]],
  [['app-build-append', ADAPTIVE, 0.65], ['gate-executor', RELEASE, 0.60]],
  [['launch-key', CORE, 0.65], ['growth-receipts', ADAPTIVE, 0.50]],
] as const;

export function replayRunnerTypesHotSplit(log: HotSplitIo['log'], useSplitPaths = true) {
  const policy = loadOverlapPolicy().hotFileSplit;
  const rows: HotSplitRow[] = [];
  let edges: OverlapEdge[] = [];
  let complete = false;
  const io: HotSplitIo = {
    readMap: () => ({ nodes: [], edges }),
    readRows: () => rows.slice(),
    append: row => { rows.push(row); },
    addCell: () => {},
    cellDone: cell => complete && cell === CELL,
    log,
  };
  const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY_MS));
  const sample = (start: number, route: boolean) => samples.flatMap((pairs, day) => {
    edges = pairs.map(([feature, file, weight]) => ({
      a: `${feature}:implementation`, b: `${feature}:follow-up`,
      kind: 'file', level: 'medium', weight, files: [route ? file : CORE],
      symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic feature overlap',
    }));
    return tick(start + day);
  });

  const registered = sample(0, false).find(receipt => receipt.event === 'registered');
  complete = true;
  edges = [];
  const split = tick(3).find(receipt => receipt.event === 'split');
  sample(4, useSplitPaths);
  edges = [];
  const early = tick(9).some(receipt => receipt.event === 'measured');
  const measured = tick(10).find(receipt => receipt.event === 'measured');
  const repeated = tick(11).some(receipt => receipt.event === 'measured');
  return { registered, split, early, measured, repeated };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Runner types overlap decreases after adaptive and release contracts move into separate files',
  async run(ctx) {
    const result = replayRunnerTypesHotSplit((event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }));
    const { registered, split, early, measured, repeated } = result;
    const ok = registered?.cell === CELL && registered.weight === 4.35 && registered.days === 3
      && registered.pairs?.length === 7 && split?.cell === CELL && split.before === 4.35
      && measured?.ok === true && measured.cell === CELL && measured.file === CORE
      && measured.before === 4.35 && measured.after === 0.65 && measured.decreased === true
      && !early && !repeated;
    return ok ? { ok: true } : { ok: false, reason: 'Expected one measured decrease after seven days', diff: JSON.stringify(result) };
  },
}];
