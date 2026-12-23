// FLEET-GOAL-AUTO-DECOMPOSE — the in-process handlers of graphs/work/goal-decompose.yaml and the one call every launcher makes
// (runGoalDecompose). Pure over ports: the sim pack passes fakes, src/worker/fleet-decompose-live.ts the live ones.
import type { InProcessHandler, InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';
import { GOAL_DECOMPOSE_GRAPH_PATH, type DecomposeGoal, type DecomposeLane, type DecomposePlan, type SizeVerdict } from './fleet-decompose.js';
import { HQ_TAKES_SPLIT, errText, goalOf, isObj, planOf, resultOf, type FleetDecomposePorts } from './fleet-decompose-context.js';
import type { CarriedCell } from '../kit/fleet-conductor/split-harvest.js';
import { createDecomposePlanningHandlers } from './fleet-decompose-planning.js';
import { createDecomposeFanOutHandler } from './fleet-decompose-fanout.js';

export { resultOf } from './fleet-decompose-context.js';
export type { DecomposeCard, FleetDecomposePorts } from './fleet-decompose-context.js';

/** `onRouted('graph')` fires the moment the walk leaves the launch path for good (a verified split starts registering) — a batch
 *  can start its launch goals without waiting for a long fan-out. Planning (≤ max_replans brain calls) is waited for, because an
 *  indivisible verdict launches the goal as one capsule (FLEET-BATCH-NO-REFUSE). */
export function createFleetDecomposeHandlers(ports: FleetDecomposePorts, onRouted?: (route: 'graph') => void): InProcessHandlerRegistry {
  const { size, scout, decompose, verify, designCard } = createDecomposePlanningHandlers(ports);
  const fanOut = createDecomposeFanOutHandler(ports);

  const register: InProcessHandler = async (ctx) => {
    // FLEET-BATCH-NO-REFUSE: the walk leaves the launch path only here (a verified split) — an indivisible goal is still launched
    onRouted?.('graph');
    const goal = goalOf(ctx);
    const plan = planOf(ctx)!;
    const rows: { id: string; ok: boolean; detail: string; cell?: CarriedCell }[] = [];
    // dependency order — a predecessor row exists before the sub-cell that names it
    const order = (resultOf(ctx.outputs['verify-plan'])?.order as string[] | undefined) ?? plan.subcells.map((x) => x.id);
    const byId = new Map(plan.subcells.map((x) => [x.id, x]));
    for (const sub of order.map((id) => byId.get(id)!).filter(Boolean)) {
      let r: { ok: boolean; detail: string; cell?: CarriedCell };
      try { r = await ports.register(sub, goal, plan); } catch (e) { r = { ok: false, detail: errText(e) }; }
      rows.push({ id: sub.id, ...r });
    }
    const failed = rows.filter((r) => !r.ok);
    // a sub-cell with no board row (HQ relay included) is never launched: no lease owner, no landing row, a dependant could not
    // name it — any failed write stops the walk before fan-out (needs a person · the rows that did land stay as the record)
    if (failed.length > 0) {
      return { ok: true, outcome: 'unregistered', result: { rows, failed: failed.length },
        evidence: { handler: 'fleet-decompose-register', failed: failed.map((r) => `${r.id}: ${r.detail}`) } };
    }
    return { ok: true, outcome: 'registered', result: { rows, failed: rows.filter((r) => !r.ok).length }, evidence: { handler: 'fleet-decompose-register', failed: rows.filter((r) => !r.ok).map((r) => `${r.id}: ${r.detail}`) } };
  };

  const finalVerify: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const prs = (resultOf(ctx.outputs['fan-out'])?.prs as Record<string, number | null> | undefined) ?? {};
    let r: { verdict: 'pass' | 'fail' | 'unverified'; detail: string };
    try { r = await ports.verifyParent(goal, prs); } catch (e) { r = { verdict: 'unverified', detail: errText(e) }; }
    return { ok: true, outcome: r.verdict, result: { ...r, prs, autopsy: r.verdict === 'fail' ? `parent done-when red after every sub-cell: ${r.detail}` : null },
      evidence: { handler: 'fleet-decompose-final-verify', verdict: r.verdict } };
  };

  const block: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const autopsy = String(resultOf(ctx.outputs['final-verify'])?.autopsy ?? resultOf(ctx.outputs['fan-out'])?.autopsy ?? 'sub-cells did not finish');
    let r: { ok: boolean; detail: string };
    try { r = await ports.markBlocked(goal, autopsy); } catch (e) { r = { ok: false, detail: errText(e) }; }
    return { ok: true, outcome: 'blocked', result: { autopsy, marked: r.ok, detail: r.detail }, evidence: { handler: 'fleet-decompose-block', marked: r.ok } };
  };

  return {
    'fleet-decompose-size': size,
    'fleet-decompose-scout': scout,
    'fleet-decompose-plan': decompose,
    'fleet-decompose-verify': verify,
    'fleet-decompose-register': register,
    'fleet-decompose-fanout': fanOut,
    'fleet-decompose-final-verify': finalVerify,
    'fleet-decompose-design-card': designCard,
    'fleet-decompose-block': block,
  };
}

export type DecomposeTerminal = 'launch' | 'decomposed' | 'needs-design' | 'indivisible' | 'blocked' | 'needs-human';

export interface DecomposeOutcome {
  readonly goal: string;
  readonly terminal: DecomposeTerminal;
  readonly runId: string;
  readonly path: readonly string[];
  readonly size: SizeVerdict | null;
  readonly plan: DecomposePlan | null;
  readonly lanes: readonly DecomposeLane[];
  readonly prs: Readonly<Record<string, number | null>>;
  readonly card: string | null;
  readonly autopsy: string | null;
  /** SPLIT-CARRIED-TO-HQ: the whole split, when this host could not write it on the board */
  readonly split?: readonly CarriedCell[];
  /** One line for the batch envelope / the caller's log. */
  readonly summary: string;
}

const TERMINALS: readonly DecomposeTerminal[] = ['launch', 'decomposed', 'needs-design', 'indivisible', 'blocked', 'needs-human'];

/** Walk graphs/work/goal-decompose.yaml for one goal. `launch` = the caller launches the goal as is; every other terminal means the
 *  graph already handled it (sub-cells ran · a decision card is up · the parent is blocked · a person must look). */
export async function runGoalDecompose(goal: DecomposeGoal, ports: FleetDecomposePorts,
  opts: { readonly root?: string; readonly runId?: string; readonly onRouted?: (route: 'graph') => void } = {}): Promise<DecomposeOutcome> {
  const { runGraph } = await import('../graph-runner/runner.js');
  const handlers = createFleetDecomposeHandlers(ports, opts.onRouted);
  const run = await runGraph(GOAL_DECOMPOSE_GRAPH_PATH, {
    quiet: true, input: { goal },
    ...(opts.runId ? { runId: opts.runId } : {}),
    deps: { ...(opts.root ? { root: opts.root } : {}), inProcessHandlers: handlers },
  });
  const outputs = Object.fromEntries(run.nodes.map((n) => [n.nodeId, n.output]));
  const last = run.path.at(-1) ?? '';
  const terminal: DecomposeTerminal = (TERMINALS as readonly string[]).includes(last) ? last as DecomposeTerminal : 'needs-human';
  const size = resultOf(outputs.size) as SizeVerdict | null;
  const dec = resultOf(outputs.decompose);
  const plan = dec && isObj(dec.plan) ? dec.plan as unknown as DecomposePlan : null;
  const fan = resultOf(outputs['fan-out']);
  const lanes = (fan?.lanes as DecomposeLane[] | undefined) ?? [];
  const prs = (fan?.prs as Record<string, number | null> | undefined) ?? {};
  const card = (resultOf(outputs['design-card'])?.card as string | null | undefined) ?? null;
  const autopsy = (resultOf(outputs.block)?.autopsy as string | undefined) ?? null;
  const retryCauses = ((fan?.tries as { summary: string }[] | undefined) ?? []).filter((t) => /(?:^|[ ·])graph error(?:[ ·]|$)/i.test(t.summary)).map((t) => t.summary);
  const id = goal.cellId ?? goal.id;
  const rows = (resultOf(outputs.register)?.rows as { id: string; ok: boolean; detail: string; cell?: CarriedCell }[] | undefined) ?? [];
  // carried only whole: one sub-cell without its row would leave a split nobody can finish
  const split = terminal === 'needs-human' && rows.some((r) => !r.ok) && rows.every((r) => r.cell) ? rows.map((r) => r.cell!) : [];
  const unregistered = rows
    .filter((r) => !r.ok).map((r) => `${r.id}: ${r.detail}`.slice(0, 200));
  const launchScope = size?.atomic_invariant
    ? `one atomic CORE (${size.atomic_invariant})`
    : `${size?.size_class ?? '?'}${size?.kind === 'subcell' ? ' sub-cell' : ''}`;
  const summary = terminal === 'launch' ? `decompose ${id}: ${launchScope} → launch as is`
    : terminal === 'decomposed' ? `decompose ${id}: ${plan?.subcells.length ?? 0} sub-cells in ${lanes.length} lanes → PRs ${Object.entries(prs).map(([k, v]) => `${k}=${v ?? 'none'}`).join(' ')}`
      : terminal === 'needs-design' ? `decompose ${id}: needs design → decision card ${card ?? '(none)'} · not launched`
        : terminal === 'indivisible' ? `decompose ${id}: big but indivisible — no valid split after ${(resultOf(outputs['verify-plan'])?.replans as number | undefined) ?? '?'} replans (${((resultOf(outputs['verify-plan'])?.reasons as string[] | undefined) ?? []).slice(0, 2).join(' · ')}) → launchable as one capsule (the batch reports whether it ran)`
        : split.length && rows.every((r) => r.detail === HQ_TAKES_SPLIT) ? `decompose ${id}: split into ${split.length} pieces → HQ writes and places them, this goal waits for them`
        : terminal === 'blocked' ? `decompose ${id}: blocked — ${autopsy ?? ''}`
          : `decompose ${id}: needs a person (${run.path.join(' → ')}${run.reason ? ` · ${run.reason}` : ''}${unregistered.length ? ` · board rows not written: ${unregistered.join(' · ')} — no sub-cell launched` : ''})`;
  return { goal: goal.id, terminal, runId: run.runId, path: run.path, size, plan, lanes, prs, card, autopsy, ...(split.length ? { split } : {}), summary: retryCauses.length ? `${summary} · previous errors: ${retryCauses.join(' | ')}` : summary };
}
