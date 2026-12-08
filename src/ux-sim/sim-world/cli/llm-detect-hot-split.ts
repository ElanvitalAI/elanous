import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-LLM-DETECT-CLI-A58220';
const DETECT = 'src/cli/llm-detect-cli.ts';
const OPERATIONS = 'src/cli/llm-operations-commands.ts';
const DAY_MS = 86_400_000;
const START_MS = Date.UTC(2026, 11, 1);

export function measureLlmDetectSplit(log: HotSplitIo['log'], splitOperations = true) {
  const policy = loadOverlapPolicy().hotFileSplit;
  const rows: HotSplitRow[] = [];
  let edges: OverlapEdge[] = [];
  let done = false;
  const io: HotSplitIo = {
    readMap: () => ({ nodes: [], edges }),
    readRows: () => rows.slice(),
    append: row => { rows.push(row); },
    addCell: () => {},
    cellDone: id => done && id === CELL,
    log,
  };
  const tick = (day: number) => hotSplitTick(io, policy, new Date(START_MS + day * DAY_MS));
  const sample = (day: number, separated: boolean) => {
    // Three independent synthetic pairs per day share the detection CLI before the split.
    edges = [
      { concern: 'detect', weight: 1.4, file: DETECT },
      { concern: 'routing', weight: 1.42, file: separated ? OPERATIONS : DETECT },
      { concern: 'spend', weight: 1.45, file: separated ? OPERATIONS : DETECT },
    ].map(({ concern, weight, file }) => ({
      a: `feature:${day}:${concern}:a`, b: `feature:${day}:${concern}:b`,
      kind: 'file', level: 'medium', weight, files: [file],
      symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic feature overlap',
    }));
    return tick(day);
  };
  sample(0, false);
  sample(1, false);
  const registered = sample(2, false).find(receipt => receipt.cell === CELL && receipt.event === 'registered');

  const splitDay = 3;
  done = true;
  edges = [];
  const split = tick(splitDay).find(receipt => receipt.cell === CELL && receipt.event === 'split');
  for (const day of [4, 5, 6]) sample(day, splitOperations);
  edges = [];
  const measurementDay = splitDay + policy.windowDays;
  const measuredForCell = (day: number) =>
    tick(day).find(receipt => receipt.cell === CELL && receipt.event === 'measured');
  const early = measuredForCell(measurementDay - 1);
  const measured = measuredForCell(measurementDay);
  const duplicate = measuredForCell(measurementDay + 1);
  return { registered, split, early, measured, duplicate };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'LLM detection overlap decreases after routing and spend commands move out',
  async run(ctx) {
    const result = measureLlmDetectSplit((event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }));
    const { registered, split, early, measured, duplicate } = result;
    const ok = registered?.weight === 12.81 && registered.days === 3 && registered.pairs?.length === 9
      && split?.before === 12.81 && measured?.ok === true && measured.file === DETECT
      && measured.before === 12.81 && measured.after === 4.2 && measured.decreased === true && !early && !duplicate;
    return ok ? { ok: true } : {
      ok: false,
      reason: 'Expected one receipt showing lower overlap after the full seven-day window',
      diff: JSON.stringify(result),
    };
  },
}];
