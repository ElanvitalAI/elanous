import { HOT_SPLIT_LOG, hotSplitTick, type HotSplitIo, type HotSplitRow } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { nodeKind } from '../../../loop-agent/v3/node-kinds.js';
import { SUPERVISOR_NODE_KINDS } from '../../../loop-agent/v3/supervisor-node-kinds.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-NODE-KINDS-4CEBD8';
const REGISTRY = 'src/loop-agent/v3/node-kinds.ts';
const SUPERVISORS = 'src/loop-agent/v3/supervisor-node-kinds.ts';
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1);
const BASELINE = 11.15;

// Each synthetic feature edits one kind definition. Replay the same pairs after the extraction.
const PAIRS_BY_DAY = [
  [['gate', 'kpi-voice'], ['gate', 'fleet-audit.observe'], ['tab-health.observe', 'canary.check'], ['canary.check', 'kpi-voice']],
  [['guardian.pulse', 'fleet-audit.observe'], ['review-loop.observe', 'ta-land.observe'], ['guardian.tick', 'tab-health.observe']],
  [['loop-agent.finish', 'mail-queue.observe'], ['memory-steward.observe', 'guardian.tick'], ['elan.life', 'qa-retro.observe']],
] as const;

function definitionFile(kind: string): string {
  return Object.hasOwn(SUPERVISOR_NODE_KINDS, kind) ? SUPERVISORS : REGISTRY;
}

function replayEdges(day: number, split: boolean): OverlapEdge[] {
  return PAIRS_BY_DAY[day]!.flatMap(([a, b], index) => {
    const file = split ? definitionFile(a) : REGISTRY;
    if (split && file !== definitionFile(b)) return [];
    return [{
      a, b, kind: 'file', level: 'medium', weight: day === 0 && index === 0 ? 1.25 : 1.1,
      files: [file], concepts: [], symbols: [], conflict: null, clash: false,
      next: 'record-only', basis: 'Synthetic feature pair editing a shared registry file',
    }];
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Extracted supervisor definitions reduce seven-day overlap on the node-kind registry',
  async run({ recorder }) {
    for (const [a, b] of PAIRS_BY_DAY.flat()) {
      for (const kind of [a, b]) {
        const definition = nodeKind(kind);
        if (!definition || (Object.hasOwn(SUPERVISOR_NODE_KINDS, kind) && definition !== SUPERVISOR_NODE_KINDS[kind])) {
          return { ok: false, diff: `The live registry is missing the expected definition for ${kind}` };
        }
      }
    }

    const policy = loadOverlapPolicy().hotFileSplit;
    const rows: HotSplitRow[] = [];
    let edges: OverlapEdge[] = [];
    let landed = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => rows.slice(),
      append: row => { rows.push(row); },
      addCell: cell => recorder.event('cell-registered', { cell: cell.id, synthetic: true }),
      cellDone: cell => cell === CELL && landed,
      log: (event, data) => recorder.event(`${HOT_SPLIT_LOG}.${event}`, { ...data, synthetic: true }),
    };
    const tick = (day: number) => hotSplitTick(io, policy, new Date(START + day * DAY_MS));

    for (const day of PAIRS_BY_DAY.keys()) {
      edges = replayEdges(day, false);
      tick(day);
    }
    const registered = rows.find(row => row.kind === 'registered' && row.cell === CELL);
    if (registered?.kind !== 'registered' || registered.weight !== BASELINE || registered.days !== 3 || registered.pairs.length !== 10) {
      return {
        ok: false, reason: 'Synthetic feature pairs did not reproduce the board baseline',
        diff: JSON.stringify({ expected: { weight: BASELINE, days: 3, pairs: 10 }, registered }),
      };
    }

    landed = true;
    edges = [];
    const split = tick(3).find(receipt => receipt.event === 'split' && receipt.cell === CELL);
    for (const day of PAIRS_BY_DAY.keys()) {
      edges = replayEdges(day, true);
      tick(day + 4);
    }
    edges = [];
    const premature = tick(9).some(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    const measured = tick(10).find(receipt => receipt.event === 'measured' && receipt.cell === CELL);
    tick(11);
    const measurements = rows.filter(row => row.kind === 'measured' && row.cell === CELL);
    const pass = measurements.length === 1 && split?.before === BASELINE && !premature && measured?.ok === true &&
      measured.file === REGISTRY && measured.before === BASELINE && measured.decreased === true;
    recorder.event('done-when', { cell: CELL, pass, synthetic: true });
    return pass ? { ok: true } : { ok: false, reason: 'Missing seven-day overlap decrease', diff: JSON.stringify({ split, premature, measured }) };
  },
}];
