import { loadOverlapPolicy, type OverlapMap } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const cell = 'HOT-FILE-SPLIT-AGENT-C154A4';
const file = 'graphs/loop-agents/run-doctor/agent.yaml';
const policyFile = 'graphs/loop-agents/run-doctor/policies.yaml';

export function runRunDoctorHotSplit(recorder: Pick<SimWorldRecorder, 'event'>): SimWorldScenarioOutcome {
  const policy = loadOverlapPolicy().hotFileSplit;
  const rows: HotSplitRow[] = [];
  let map: Pick<OverlapMap, 'nodes' | 'edges'> = { nodes: [], edges: [] };
  let green = false;
  const registered = new Set<string>();
  const io: HotSplitIo = {
    readMap: () => map,
    readRows: () => rows.slice(),
    append: row => { rows.push(row); },
    addCell: candidate => { registered.add(candidate.id); },
    cellDone: id => green && id === cell && registered.has(id),
    log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, data),
  };

  function tick(day: number, pair?: string, weight = 0, path = file) {
    map = { nodes: [], edges: pair ? [{
      a: 'run-doctor', b: pair, kind: 'file', level: 'medium', weight,
      files: [path], symbols: [], concepts: [], conflict: null, clash: false,
      next: 'record-only', basis: 'Synthetic feature overlap',
    }] : [] };
    return hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, day)));
  }

  tick(4, 'diagnosis-thresholds', 1.1);
  tick(5, 'hand-stall-budget', 1.2);
  tick(6, 'wake-routing', 0.89);
  green = true;
  tick(7);
  tick(8, 'diagnosis-thresholds', 1.1, policyFile);
  tick(9, 'hand-stall-budget', 1.2, policyFile);
  tick(10, 'wake-routing', 0.89);
  const early = tick(13).some(receipt => receipt.event === 'measured');
  const measured = tick(14).find(receipt => receipt.event === 'measured' && receipt.cell === cell);
  if (early || !measured?.ok || measured.before !== 3.19 || measured.after !== 0.89 || !measured.decreased) {
    return { ok: false, reason: 'Expected the seven-day Run Doctor overlap decrease',
      diff: `Early measurement: ${early}. Day seven receipt: ${JSON.stringify(measured ?? null)}.` };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Run Doctor policy split lowers seven-day overlap',
  run: async ({ recorder }) => runRunDoctorHotSplit(recorder),
}];
