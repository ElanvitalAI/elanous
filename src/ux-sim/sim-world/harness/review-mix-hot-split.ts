import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const cell = 'HOT-FILE-SPLIT-LIVE-B9BF87';
const file = 'src/kit/review-mix/live.ts';
const dayMs = 86_400_000;
const splitAt = Date.UTC(2026, 11, 7);

export function runReviewMixHotSplit(recorder: Pick<SimWorldRecorder, 'event'>): SimWorldScenarioOutcome {
  const policy = loadOverlapPolicy().hotFileSplit;
  const ledger: HotSplitRow[] = [];
  let edges: OverlapEdge[] = [];
  let registered: string | undefined;
  let done = false;
  const io: HotSplitIo = {
    readMap: () => ({ nodes: [], edges }),
    readRows: () => ledger.slice(),
    append: row => { ledger.push(row); },
    addCell: candidate => { registered = candidate.id; },
    cellDone: id => done && id === registered,
    log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
  };

  // Three synthetic change pairs shared live.ts. After extraction, only the routing pair still shares it.
  const changes = [
    { a: 'claude-probe', b: 'review-routing', destination: 'src/kit/review-mix/claude-fuel.ts' },
    { a: 'gemini-availability', b: 'review-routing', destination: 'src/kit/review-mix/gemini-availability.ts' },
    { a: 'failure-streak', b: 'review-routing', destination: file },
  ];
  function observe(offset: number, change?: typeof changes[number]) {
    const changedPath = change && (offset < 0 ? file : change.destination);
    edges = change && changedPath === file ? [{
      a: change.a, b: change.b, kind: 'file', level: 'medium', weight: 1.86,
      files: [file], symbols: [], concepts: [], conflict: null, clash: false,
      next: 'record-only', basis: 'Synthetic changes share the review routing path',
    }] : [];
    return hotSplitTick(io, policy, new Date(splitAt + offset * dayMs));
  }

  changes.forEach((change, index) => observe(index - changes.length, change));
  done = true;
  observe(0);
  changes.forEach((change, index) => observe(index + 1, change));
  const early = observe(6).some(receipt => receipt.event === 'measured');
  const measured = observe(7).find(receipt => receipt.event === 'measured');
  if (early || !measured?.ok || measured.cell !== cell || measured.before !== 5.58 || measured.decreased !== true) {
    return {
      ok: false,
      reason: 'Expected a decrease from 5.58 after a full seven-day window',
      diff: JSON.stringify({ early, measured }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Review mix split lowers seven-day overlap',
  run: async ({ recorder }) => runReviewMixHotSplit(recorder),
}];
