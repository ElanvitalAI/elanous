// FLEET-GOAL-AUTO-DECOMPOSE ⊕ `eln fleet batch` — every goal walks graphs/work/goal-decompose.yaml before a capsule spawns.
// `launch` goals go on to runFleetBatch unchanged (as soon as every walk has routed — a long decomposition never holds them);
// every other terminal is one envelope (decomposed · needs-design · indivisible → a tab/Pod · blocked · needs-human): the graph already ran the sub-cells,
// raised the card or blocked the parent.
import type { BatchEnvelope, BatchGoal, EnvelopeState } from './fleet-batch.js';
import { goalIds } from './fleet-batch.js';
import type { DecomposeOutcome, DecomposeTerminal } from './fleet-decompose-graph.js';
import type { DecomposeGoal } from './fleet-decompose.js';

const STATE: Readonly<Record<Exclude<DecomposeTerminal, 'launch'>, EnvelopeState>> = {
  decomposed: 'done', 'needs-design': 'refused', indivisible: 'refused', blocked: 'failed', 'needs-human': 'failed',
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

/** Walk every goal at once. A thrown walk = that goal needs a person, never the batch's end. */
export function decomposeBatchGoals(goals: readonly BatchGoal[], walk: Walk): DecomposeSplit {
  const ids = goalIds(goals);
  const routed = goals.map(() => { let r!: (launch: boolean) => void; const p = new Promise<boolean>((res) => { r = res; }); return { p, r }; });
  const walks = goals.map(async (g, i): Promise<DecomposeOutcome> => {
    const goal: DecomposeGoal = { id: ids[i]!, goal: g.goal, ...(g.cellId ? { cellId: g.cellId } : {}), ...(g.parent ? { parent: g.parent } : {}), ...(g.files ? { files: g.files } : {}) };
    try {
      const o = await walk(goal, () => routed[i]!.r(false));
      routed[i]!.r(o.terminal === 'launch');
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
    handled: outcomes.flatMap((o, i) => o.terminal === 'launch' ? [] : [{
      id: ids[i]!, goal: goals[i]!.goal, lane: `decompose:${o.terminal}`, workerId: null, state: STATE[o.terminal], summary: o.summary, left: [] as string[],
    }]),
  }));
  return { launch, done };
}
