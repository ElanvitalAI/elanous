import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-AGENT-YAML-EBF45A';
const YAML = 'src/loop-agent/v3/agent-yaml.ts';
const SCALE = 'src/loop-agent/v3/agent-yaml-scale.ts';
const DAY = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');

export function runAgentYamlHotSplit(log: HotSplitIo['log'], splitScale = true) {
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
  const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY));
  // Four of the fourteen synthetic feature pairs change only the extracted scale parser after the split.
  const sample = (startDay: number, moveScale: boolean) => {
    for (let day = 0; day < 3; day++) {
      edges = Array.from({ length: day === 2 ? 4 : 5 }, (_, index): OverlapEdge => {
        const pair = day * 5 + index;
        return {
          a: `feature:${pair}:a`, b: `feature:${pair}:b`, kind: 'file', level: 'medium',
          weight: pair === 13 ? 1.38 : 1.3, files: [moveScale && pair < 4 ? SCALE : YAML],
          symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic feature overlap',
        };
      });
      tick(startDay + day);
    }
    edges = [];
  };

  sample(0, false);
  const registration = rows.find(row => row.kind === 'registered');
  complete = true;
  const split = tick(3).find(receipt => receipt.event === 'split');
  sample(4, splitScale);
  const early = tick(9).some(receipt => receipt.event === 'measured');
  const measured = tick(10).find(receipt => receipt.event === 'measured');
  const repeated = tick(11).some(receipt => receipt.event === 'measured');
  return { registration, split, early, measured, repeated };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Agent YAML overlap decreases after extracting the scale parser',
  async run(ctx) {
    const result = runAgentYamlHotSplit((event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }));
    const { registration, split, early, measured, repeated } = result;
    const ok = registration?.cell === CELL && registration.file === YAML && registration.weight === 18.28 && registration.days === 3
      && registration.pairs.length === 14 && split?.cell === CELL && split.before === 18.28
      && measured?.ok === true && measured.cell === CELL && measured.file === YAML
      && measured.before === 18.28 && measured.after === 13.08 && measured.decreased === true && !early && !repeated;
    return ok ? { ok: true } : {
      ok: false, reason: 'Expected one measured decrease after a full seven-day window', diff: JSON.stringify(result),
    };
  },
}];
