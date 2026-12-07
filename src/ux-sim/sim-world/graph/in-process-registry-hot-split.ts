import { classifyInProcessHandlerError } from '../../../graph-runner/in-process-handler-faults.js';
import { classifyInProcessHandlerError as registryClassifier } from '../../../graph-runner/in-process-registry.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-IN-PROCESS-REGISTRY-39ADA3';
const REGISTRY = 'src/graph-runner/in-process-registry.ts';
const FAULTS = 'src/graph-runner/in-process-handler-faults.ts';
const DAY_MS = 86_400_000;
const START = Date.parse('2026-12-01T00:00:00Z');

// Each day models three distinct feature pairs. Only the first pair still shares
// a file when the fault policy and registry have separate ownership.
function edgesForDay(day: number, split: boolean): OverlapEdge[] {
  const faultPath = split ? FAULTS : REGISTRY;
  const touches = [
    { a: 'registration', b: 'lookup', left: REGISTRY, right: REGISTRY, weight: 0.82 },
    { a: 'registration', b: 'classification', left: REGISTRY, right: faultPath, weight: 0.82 },
    { a: 'lookup', b: 'fault-taxonomy', left: REGISTRY, right: faultPath, weight: day === 2 ? 0.86 : 0.82 },
  ];
  return touches.filter(({ left, right }) => left === right).map(({ a, b, left, weight }) => ({
    a: `${a}-${day}`, b: `${b}-${day}`, kind: 'file', level: 'medium', weight,
    files: [left], symbols: [], concepts: [], conflict: null, clash: false,
    next: 'record-only', basis: 'Synthetic feature touches',
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Separating handler fault classification lowers the registry’s seven-day overlap',
  async run({ recorder }) {
    if (registryClassifier !== classifyInProcessHandlerError) {
      return { ok: false, diff: 'The registry must use the extracted fault classifier.' };
    }
    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let landed = false;
    let edges: OverlapEdge[] = [];
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => [...rows],
      append: row => { rows.push(row); },
      addCell: cell => { recorder.event('board.registered', { cell: cell.id }); },
      cellDone: cell => landed && cell === CELL,
      log: (event, data) => recorder.event(HOT_SPLIT_LOG, { ...data, event }),
    };
    const tick = (day: number, touches: OverlapEdge[] = []) => {
      edges = touches;
      return hotSplitTick(io, policy, new Date(START + day * DAY_MS));
    };

    tick(0, edgesForDay(0, false));
    tick(1, edgesForDay(1, false));
    const registered = tick(2, edgesForDay(2, false)).find(receipt => receipt.event === 'registered');
    if (registered?.cell !== CELL || registered.weight !== 7.42 || registered.days !== 3 || registered.pairs?.length !== 9) {
      return { ok: false, diff: 'Expected registration at weight 7.42 across three days and nine pairs.' };
    }
    landed = true;
    const split = tick(3).find(receipt => receipt.event === 'split');
    if (split?.cell !== CELL || split.before !== 7.42) {
      return { ok: false, diff: 'Expected a split receipt carrying the 7.42 baseline.' };
    }
    tick(4, edgesForDay(0, true));
    const early = tick(9, edgesForDay(1, true));
    if (early.some(receipt => receipt.event === 'measured')) {
      return { ok: false, diff: 'The measurement arrived before seven days elapsed.' };
    }
    const measured = tick(10).find(receipt => receipt.event === 'measured');
    if (measured?.cell !== CELL || measured.before !== 7.42 || measured.after !== 1.64 || measured.decreased !== true) {
      return { ok: false, diff: 'Expected the measured receipt to show a decrease from 7.42 to 1.64.' };
    }
    return { ok: true };
  },
}];
