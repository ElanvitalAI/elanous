// FLEET-GOAL-AUTO-DECOMPOSE ⊕ `eln fleet batch` — goals walk graphs/work/goal-decompose.yaml unless eligible to launch directly.
// `launch` goals go on to runFleetBatch unchanged (as soon as every walk has routed — a long decomposition never holds them);
// every other terminal is one envelope (decomposed · needs-design · blocked · needs-human): the graph already ran the sub-cells,
// raised the card or blocked the parent. FLEET-BATCH-NO-REFUSE: indivisible (big, no valid split) is launched as one capsule — never refused.
import type { BatchEnvelope, BatchGoal, EnvelopeState } from './fleet-batch.js';
import { goalIds } from './fleet-batch.js';
import type { DecomposeOutcome, DecomposeTerminal } from './fleet-decompose-graph.js';
import { loadFleetDecomposePolicy, parseCellText, sizeGoal, type DecomposeGoal } from './fleet-decompose.js';

/** Terminals the batch launches as one capsule. */
const LAUNCHES: readonly DecomposeTerminal[] = ['launch', 'indivisible'];
const STATE: Readonly<Record<Exclude<DecomposeTerminal, 'launch' | 'indivisible'>, EnvelopeState>> = {
  decomposed: 'done', 'needs-design': 'refused', blocked: 'failed', 'needs-human': 'failed',
};

export interface DecomposedBatch {
  /** One envelope per goal the graph handled (input order). */
  readonly handled: readonly BatchEnvelope[];
  readonly outcomes: readonly DecomposeOutcome[];
}

export interface DecomposeSplit {
  /** Resolves once every goal has routed: the goals to launch as is (input order). */
  readonly launch: Promise<readonly BatchGoal[]>;
  /** Resolves when every walk ended (decompositions included). */
  readonly done: Promise<DecomposedBatch>;
}

type Walk = (goal: DecomposeGoal, onRouted: (route: 'graph') => void) => Promise<DecomposeOutcome>;

/** Walk every goal at once. A thrown walk = that goal needs a person, never the batch's end. A goal `asIs` answers true for
 *  (FLEET-BATCH-GOAL-DELIVERABLE: a non-code goal · its work graph is its plan) is launched without a walk. */
export function decomposeBatchGoals(goals: readonly BatchGoal[], walk: Walk, asIs: (goal: BatchGoal) => boolean = () => false): DecomposeSplit {
  const ids = goalIds(goals);
  const routed = goals.map(() => { let r!: (launch: boolean) => void; const p = new Promise<boolean>((res) => { r = res; }); return { p, r }; });
  const walks = goals.map(async (g, i): Promise<DecomposeOutcome> => {
    if (asIs(g)) { routed[i]!.r(true); return { goal: ids[i]!, terminal: 'launch', runId: '', path: [], size: null, plan: null, lanes: [], prs: {}, card: null, autopsy: null, summary: 'launched as is (not code work)' }; }
    const goal: DecomposeGoal = { id: ids[i]!, goal: g.goal, contract: g.contract, ...(g.cellId ? { cellId: g.cellId } : {}), ...(g.parent ? { parent: g.parent } : {}), ...(g.files ? { files: g.files } : {}), ...(g.pastFailures ? { pastFailures: g.pastFailures } : {}) };
    try {
      if (goal.files?.length) {
        const policy = loadFleetDecomposePolicy();
        const parsed = parseCellText(goal.goal, policy);
        const size = sizeGoal({ goal, parsed, files: [], radiusFiles: 0, pastFailures: goal.pastFailures ?? 0 }, policy);
        if (size.as_is && size.open_questions === 0) {
          routed[i]!.r(true);
          return { goal: goal.id, terminal: 'launch', runId: '', path: [], size: null, plan: null, lanes: [], prs: {}, card: null, autopsy: null, summary: 'launched as is (listed files)' };
        }
      }
      const o = await walk(goal, () => routed[i]!.r(false));
      routed[i]!.r(LAUNCHES.includes(o.terminal));
      return o;
    } catch (e) {
      routed[i]!.r(false);
      return { goal: goal.id, terminal: 'needs-human', runId: '', path: [], size: null, plan: null, lanes: [], prs: {}, card: null, autopsy: null,
        summary: `decompose ${goal.cellId ?? goal.id}: walk threw — ${e instanceof Error ? e.message : String(e)}` };
    }
  });
  const launch = Promise.all(routed.map((x) => x.p)).then((flags) => goals.flatMap((g, i) => (flags[i] ? [{ ...g, id: ids[i]! }] : [])));
  const done = Promise.all(walks).then((outcomes): DecomposedBatch => ({
    outcomes,
    handled: outcomes.flatMap((o, i) => o.terminal === 'launch' || o.terminal === 'indivisible' ? [] : [{
      id: ids[i]!, goal: goals[i]!.goal, lane: `decompose:${o.terminal}`, workerId: null, state: STATE[o.terminal], summary: o.summary, left: [] as string[],
    }]),
  }));
  return { launch, done };
}

/** FLEET-BATCH-NO-REFUSE: the batch's one line opens with «launched K of N» (K = capsules spawned) — 12-06 msb1 «nothing launched
 *  as is» hid that 0 of 4 goals ran. */
export function fleetBatchCliSummary(goals: number, launched: readonly { workerId: string | null }[], batchSummary: string | null,
  handled: readonly { id: string; lane: string }[], indivisible: readonly string[]): string {
  const k = launched.filter((e) => e.workerId !== null).length;
  return [`launched ${k} of ${goals}`, batchSummary ?? 'batch: no goal launched as is',
    ...(indivisible.length ? [`indivisible → one capsule: ${indivisible.join(', ')}`] : []),
    ...(handled.length ? [`decompose: ${handled.map((e) => `${e.id} ${e.lane.replace('decompose:', '')}`).join(' · ')}`] : [])].join(' · ');
}
