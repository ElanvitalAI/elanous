import { loadOverlapPolicy, type OverlapMap } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const cell = 'HOT-FILE-SPLIT-SELF-IMPLEMENT-POD-2EE7D5';
const surfaces = 'src/task-orchestrator/surfaces';
const file = `${surfaces}/self-implement-pod.ts`;
const splitAt = Date.parse('2026-12-04T13:28:02.000Z');
const day = 86_400_000;

function overlap(a: string, b: string, weight: number, path = file): OverlapMap['edges'][number] {
  return {
    a, b, weight, kind: 'file', level: 'medium', files: [path], symbols: [], concepts: [],
    conflict: null, clash: false, next: 'record-only', basis: 'Synthetic pod stage feature pair',
  };
}

export function runSelfImplementPodHotSplit(recorder: Pick<SimWorldRecorder, 'event'>): SimWorldScenarioOutcome {
  const policy = loadOverlapPolicy().hotFileSplit;
  const rows: HotSplitRow[] = [];
  let edges: OverlapMap['edges'] = [];
  let registered: string | undefined;
  let green = false;
  const io: HotSplitIo = {
    readMap: () => ({ nodes: [], edges }),
    readRows: () => rows.slice(),
    append: row => { rows.push(row); },
    addCell: candidate => { registered = candidate.id; },
    cellDone: id => green && id === registered,
    log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
  };

  function tick(offset: number, overlaps: OverlapMap['edges'] = []) {
    edges = overlaps;
    return hotSplitTick(io, policy, new Date(splitAt + offset * day));
  }

  tick(-3, [overlap('admission', 'job-spec', 1.2), overlap('image', 'credentials', 1.2)]);
  tick(-2, [overlap('job-spec', 'result-parser', 1.25), overlap('admission', 'image', 1.25)]);
  tick(-1, [overlap('credentials', 'result-parser', 2.11)]);
  green = true;
  tick(0);
  // Stage work now overlaps in its own module. Launch and retry still share the pod surface.
  tick(2, [overlap('image-pin', 'image-freshness', 1.2, `${surfaces}/pod-stages/image.ts`),
    overlap('launch', 'retry', 0.81)]);

  const early = tick(6).some(receipt => receipt.event === 'measured');
  const measured = tick(7).find(receipt => receipt.event === 'measured' && receipt.cell === cell);
  if (early || !measured?.ok || measured.before !== 7.01 || measured.decreased !== true) {
    return {
      ok: false,
      reason: 'Expected a seven-day decrease from 7.01 for the pod stage split',
      diff: `Early measurement: ${early}. Measurement at seven days: ${JSON.stringify(measured ?? null)}.`,
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Pod stage split lowers seven-day overlap',
  run: async ({ recorder }) => runSelfImplementPodHotSplit(recorder),
}];
