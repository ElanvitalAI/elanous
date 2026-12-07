import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-SUBAGENT-OVERFLOW-B6C4CF';
const FILE = 'src/worker/subagent-overflow.ts';
const TRANSPORT = 'src/worker/subagent-overflow-ssh.ts';
const DAY_MS = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');

export function runOverflowHotSplit(log: HotSplitIo['log'], splitTransport = true) {
  const policy = loadOverlapPolicy().hotFileSplit;
  const rows: HotSplitRow[] = [];
  let edges: OverlapEdge[] = [];
  let completed = false;
  const io: HotSplitIo = {
    readMap: () => ({ nodes: [], edges }),
    readRows: () => rows.slice(),
    append: row => { rows.push(row); },
    addCell: () => {},
    cellDone: cell => cell === CELL && completed,
    log,
  };
  const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY_MS));
  const sample = (day: number, transportFile: string) => {
    // Seven pairs per day. Six concern SSH transport and one concerns overflow placement.
    edges = Array.from({ length: 7 }, (_, pair): OverlapEdge => ({
      a: `synthetic:${day}:${pair}:a`, b: `synthetic:${day}:${pair}:b`, kind: 'file', level: 'medium',
      weight: pair === 0 ? 1.02 : 1, files: [pair === 0 ? FILE : transportFile],
      symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic worker overlap',
    }));
  };
  sample(0, FILE);
  tick(0);
  sample(1, FILE);
  tick(1);
  sample(2, FILE);
  const registered = tick(2).find(receipt => receipt.event === 'registered');
  edges = [];
  completed = true;
  const split = tick(3).find(receipt => receipt.event === 'split');
  for (let day = 0; day < 3; day++) {
    sample(day, splitTransport ? TRANSPORT : FILE);
    tick(day + 4);
  }
  edges = [];
  const early = tick(9).some(receipt => receipt.event === 'measured');
  const measured = tick(10).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
  const repeated = tick(11).some(receipt => receipt.event === 'measured');
  return { registered, split, early, measured, repeated };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Subagent overflow overlap decreases after SSH transport moves to its own module',
  async run(ctx) {
    const result = runOverflowHotSplit((event, data) => ctx.recorder.event(HOT_SPLIT_LOG, { ...data, event }));
    const { registered, split, early, measured, repeated } = result;
    const ok = registered?.cell === CELL && registered.weight === 21.06 && registered.days === 3
      && registered.pairs?.length === 21 && split?.cell === CELL && split.before === 21.06
      && measured?.ok === true && measured.file === FILE && measured.before === 21.06
      && measured.after === 3.06 && measured.decreased === true && !early && !repeated;
    return ok ? { ok: true } : { ok: false, reason: 'Expected one measured decrease after seven days', diff: JSON.stringify(result) };
  },
}];
