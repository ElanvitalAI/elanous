import { loadOverlapPolicy, type OverlapMap } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const cell = 'HOT-FILE-SPLIT-SELF-REVIEW-CLI-TEST-9354D5';
const file = 'src/agent-substrate/self-review-cli.test.ts';
const splitAt = Date.parse('2026-12-07T00:00:00.000Z');
const day = 86_400_000;

export function runSelfReviewHotSplit(recorder: Pick<SimWorldRecorder, 'event'>): SimWorldScenarioOutcome {
  const policy = loadOverlapPolicy().hotFileSplit;
  const rows: HotSplitRow[] = [];
  let map: Pick<OverlapMap, 'nodes' | 'edges'> = { nodes: [], edges: [] };
  let registered: string | undefined;
  let green = false;
  const io: HotSplitIo = {
    readMap: () => map,
    readRows: () => rows.slice(),
    append: row => { rows.push(row); },
    addCell: candidate => { registered = candidate.id; },
    cellDone: id => green && id === registered,
    log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
  };

  function tick(offset: number, weight?: number, pair = 'acp-model') {
    map = { nodes: [], edges: weight === undefined ? [] : [{
      a: 'delta-review', b: pair, kind: 'file', level: 'medium', weight,
      files: [file], symbols: [], concepts: [], conflict: null, clash: false,
      next: 'record-only', basis: 'Synthetic feature pair',
    }] };
    return hotSplitTick(io, policy, new Date(splitAt + offset * day));
  }

  tick(-3, 1.55);
  tick(-2, 1.55);
  tick(-1, 0.88, 'review-provenance');
  green = true;
  tick(0);
  // Delta review and ACP model changes now touch separate suites. The provenance pair still overlaps.
  tick(2, 0.88, 'review-provenance');
  const measured = tick(7).find(receipt => receipt.event === 'measured' && receipt.cell === cell);
  if (!measured?.ok || measured.before !== 3.98 || measured.decreased !== true) {
    return {
      ok: false,
      reason: 'Expected a seven-day decrease from 3.98 for the self-review test split',
      diff: `Expected a successful measured receipt for ${cell}. Observed ${JSON.stringify(measured ?? null)}.`,
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Self-review test split lowers seven-day overlap',
  run: async ({ recorder }) => runSelfReviewHotSplit(recorder),
}];
