// FLEET-GOAL-AUTO-DECOMPOSE — the in-process handlers of graphs/work/goal-decompose.yaml and the one call every launcher makes
// (runGoalDecompose). Pure over ports: the sim pack passes fakes, src/worker/fleet-decompose-live.ts the live ones.
//   size         code: parseCellText ⊕ ports.radiusOf (tsc-radius import graph) ⊕ ports.pastFailures (outcomes ledger)
//   scout        code: repo files whose path shares words with the cell — the brain's file menu (grounding)
//   decompose    LLM: ports.llm — the Elanous brain layer (role-llm · policy plan.llm_role) · never a raw CLI
//   verify-plan  check: verifyPlan · replan with the reasons ≤ plan.max_replans · then exhausted → indivisible (launched as one capsule)
//   register     code: ports.register — every sub-cell on the board under the parent · any failed write → unregistered (no fan-out)
//   fan-out      flow: map-reduce@1 core (runMapReduceMap · one shard per lane · reduce aggregate = aggregate@1 checks · decide)
//   final-verify check: ports.verifyParent — the parent's done-when / sim scene
//   design-card  human: ports.raiseCard · block: ports.markBlocked (the autopsy)
import { contractFromGoal } from '../kit/goal-contract/index.js';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';
import {
  cellPart, decomposePrompt, legacySubcellContract, newLaneMemo, parseCellText, scoutCandidates, parsePlanText, planLanes, runLane, sizeGoal, verifyPlan, GOAL_DECOMPOSE_GRAPH_PATH,
  type DecomposeGoal, type DecomposeLane, type DecomposePlan, type FleetDecomposePolicy, type LaneResult, type SizeVerdict, type SubCell,
} from './fleet-decompose.js';
import { decideMapReduce, loadMapReducePolicy, reduceRows, runMapReduceMap, type MapReducePolicy } from './map-reduce.js';
import type { SubagentScaleOutPolicy } from './subagent-scale-out.js';

export interface DecomposeCard {
  readonly parent: string;
  readonly title: string;
  readonly questions: readonly string[];
  readonly why: string;
}

export interface FleetDecomposePorts {
  readonly policy: FleetDecomposePolicy;
  /** Named path exists in the repo the goal runs on. */
  readonly fileExists: (path: string) => boolean;
  /** A repo path is a file, a directory, or missing. */
  readonly pathState: (path: string) => 'file' | 'dir' | 'missing';
  /** Tracked repo files under scout.roots (the scout node's menu). */
  readonly listFiles: () => readonly string[];
  /** Files within the policy radius of these files (importers within radius_depth · the files themselves excluded). */
  readonly radiusOf: (files: readonly string[]) => readonly string[];
  readonly pastFailures: (cellId: string) => number;
  /** The brain layer: one completion (system, user) → text. */
  readonly llm: (system: string, user: string) => Promise<string>;
  readonly register: (sub: SubCell, parent: DecomposeGoal, plan: DecomposePlan) => Promise<{ ok: boolean; detail: string }>;
  readonly runSubCell: (sub: SubCell, attempt: number, parent: DecomposeGoal, plan: DecomposePlan) => Promise<{ ok: boolean; pr: number | null; summary: string }>;
  readonly onInfraRetry?: (sub: string, cause: string) => void;
  readonly verifyParent: (parent: DecomposeGoal, prs: Readonly<Record<string, number | null>>) => Promise<{ verdict: 'pass' | 'fail' | 'unverified'; detail: string }>;
  readonly raiseCard: (card: DecomposeCard) => Promise<{ ok: boolean; id: string | null; detail: string }>;
  readonly markBlocked: (parent: DecomposeGoal, autopsy: string) => Promise<{ ok: boolean; detail: string }>;
  /** map-reduce@1 policy overrides (the sim pins them) — default graphs/policies/map-reduce.yaml / subagent-scale-out.yaml. */
  readonly mapReducePolicy?: MapReducePolicy;
  readonly scalePolicy?: SubagentScaleOutPolicy;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A node's stored output → its handler `result` (the runner may keep it as a JSON string). */
export function resultOf(output: unknown): Record<string, unknown> | null {
  const parsed = typeof output === 'string' ? (() => { try { return JSON.parse(output) as unknown; } catch { return null; } })() : output;
  if (!isObj(parsed)) return null;
  return isObj(parsed.result) ? parsed.result : parsed;
}

function goalOf(ctx: InProcessHandlerContext): DecomposeGoal {
  const input = (ctx.graphInput ?? ctx.input) as Record<string, unknown> | null;
  const g = isObj(input) && isObj(input.goal) ? input.goal : null;
  if (!g || typeof g.goal !== 'string' || typeof g.id !== 'string') throw new Error('goal-decompose: input.goal {id, goal} is required');
  return {
    id: g.id, goal: g.goal, contract: g.contract,
    ...(typeof g.cellId === 'string' && g.cellId.trim() ? { cellId: g.cellId.trim() } : {}),
    ...(typeof g.parent === 'string' && g.parent.trim() ? { parent: g.parent.trim() } : {}),
    ...(Array.isArray(g.files) ? { files: g.files.filter((f): f is string => typeof f === 'string') } : {}),
  };
}

const planOf = (ctx: InProcessHandlerContext): DecomposePlan | null => {
  const r = resultOf(ctx.outputs.decompose);
  return r && isObj(r.plan) && Array.isArray((r.plan as { subcells?: unknown }).subcells) ? r.plan as unknown as DecomposePlan : null;
};
const sizeOf = (ctx: InProcessHandlerContext): SizeVerdict | null => resultOf(ctx.outputs.size) as SizeVerdict | null;

/** `onRouted('graph')` fires the moment the walk leaves the launch path for good (a verified split starts registering) — a batch
 *  can start its launch goals without waiting for a long fan-out. Planning (≤ max_replans brain calls) is waited for, because an
 *  indivisible verdict launches the goal as one capsule (FLEET-BATCH-NO-REFUSE). */
export function createFleetDecomposeHandlers(ports: FleetDecomposePorts, onRouted?: (route: 'graph') => void): InProcessHandlerRegistry {
  const policy = ports.policy;
  let replans = 0;
  const memo = newLaneMemo();
  let lanesRun: LaneResult[] = [];

  const size: InProcessHandler = (ctx) => {
    try {
      const goal = goalOf(ctx);
      const parsed = parseCellText(goal.goal, policy);
      const files = [...new Set([...(goal.files ?? []), ...parsed.namedFiles])].filter((f) => ports.fileExists(f));
      const radius = goal.parent ? 0 : new Set([...files, ...ports.radiusOf(files)]).size;
      const verdict = sizeGoal({ goal, parsed, files, radiusFiles: radius, pastFailures: goal.parent ? 0 : Math.max(ports.pastFailures(goal.cellId ?? goal.id), goal.pastFailures ?? 0) }, policy);
      return { ok: true, outcome: 'sized', result: verdict, evidence: { handler: 'fleet-decompose-size', reasons: verdict.reasons } };
    } catch (e) {
      return { ok: false, outcome: 'fail', error: errText(e), evidence: { handler: 'fleet-decompose-size' } };
    }
  };

  const scout: InProcessHandler = (ctx) => {
    const goal = goalOf(ctx);
    try {
      const candidates = scoutCandidates(cellPart(goal.goal, policy), ports.listFiles(), policy);
      return { ok: true, outcome: 'scouted', result: { candidates }, evidence: { handler: 'fleet-decompose-scout', candidates: candidates.length } };
    } catch (e) {
      // no menu is not fatal — the brain plans from the cell text and verify still checks every path
      return { ok: true, outcome: 'scouted', result: { candidates: [], error: errText(e) }, evidence: { handler: 'fleet-decompose-scout', candidates: 0 } };
    }
  };

  const decompose: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const s = sizeOf(ctx);
    const rejected = ctx.outputs['verify-plan'] ? (resultOf(ctx.outputs['verify-plan'])?.reasons as string[] | undefined) ?? [] : [];
    const candidates = (resultOf(ctx.outputs.scout)?.candidates as string[] | undefined) ?? [];
    const { system, user } = decomposePrompt(goal, s ?? sizeGoal({ goal, parsed: parseCellText(goal.goal, policy), files: [], radiusFiles: 0, pastFailures: 0 }, policy), policy, rejected, candidates);
    let text: string;
    try { text = await ports.llm(system, user); } catch (e) { return { ok: false, outcome: 'fail', error: `brain: ${errText(e)}`, evidence: { handler: 'fleet-decompose-plan' } }; }
    const plan = parsePlanText(text);
    // an unparseable answer is a rejected plan (verify names why) — never a crash
    return { ok: true, outcome: 'planned', result: 'error' in plan ? { plan: { subcells: [] }, parseError: plan.error } : { plan },
      evidence: { handler: 'fleet-decompose-plan', subcells: 'error' in plan ? 0 : plan.subcells.length, replan: rejected.length > 0 } };
  };

  const verify: InProcessHandler = (ctx) => {
    const plan = planOf(ctx) ?? { subcells: [] };
    const parseError = resultOf(ctx.outputs.decompose)?.parseError;
    const goal = goalOf(ctx);
    const contract = contractFromGoal(goal);
    const v = verifyPlan(plan, policy, ports.pathState, goal.files ?? [], 'value' in contract ? contract.value : undefined);
    // a parent without a contract registers each sub-cell with the contract promoted from its sim line — a line that names no
    // registered world/SCENE-ID is a re-plan reason here, not a register failure later (#43818 r4)
    const legacy = 'missing' in contract && contract.missing
      ? plan.subcells.filter((sub) => !legacySubcellContract(sub)).map((sub) => `${sub.id}: sim line must name a registered world and SCENE-ID («eln sim new <world>/<SCENE-ID>») — the parent has no goal contract`)
      : [];
    const reasons = [...(typeof parseError === 'string' ? [parseError] : []), ...v.reasons, ...legacy];
    if (reasons.length === 0) return { ok: true, outcome: 'ok', result: { ok: true, reasons: [], order: v.order, replans }, evidence: { handler: 'fleet-decompose-verify' } };
    if (replans >= policy.plan.maxReplans) return { ok: true, outcome: 'exhausted', result: { ok: false, reasons, order: [], replans }, evidence: { handler: 'fleet-decompose-verify', reasons } };
    replans += 1;
    return { ok: true, outcome: 'replan', result: { ok: false, reasons, order: [], replans }, evidence: { handler: 'fleet-decompose-verify', reasons } };
  };

  const register: InProcessHandler = async (ctx) => {
    // FLEET-BATCH-NO-REFUSE: the walk leaves the launch path only here (a verified split) — an indivisible goal is still launched
    onRouted?.('graph');
    const goal = goalOf(ctx);
    const plan = planOf(ctx)!;
    const rows: { id: string; ok: boolean; detail: string }[] = [];
    // dependency order — a predecessor row exists before the sub-cell that names it
    const order = (resultOf(ctx.outputs['verify-plan'])?.order as string[] | undefined) ?? plan.subcells.map((x) => x.id);
    const byId = new Map(plan.subcells.map((x) => [x.id, x]));
    for (const sub of order.map((id) => byId.get(id)!).filter(Boolean)) {
      let r: { ok: boolean; detail: string };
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

  const fanOut: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const plan = planOf(ctx)!;
    const order = (resultOf(ctx.outputs['verify-plan'])?.order as string[] | undefined) ?? plan.subcells.map((s) => s.id);
    const lanes = planLanes(plan, order, ports.radiusOf);
    const byLane = new Map(lanes.map((l) => [l.lane, l]));
    const subs = new Map(plan.subcells.map((s) => [s.id, s]));
    lanesRun = [];
    const runOneLane = async (lane: DecomposeLane, signal?: AbortSignal): Promise<LaneResult> => {
      const r = await runLane(lane, subs, policy.fanOut.subcellAttempts, (sub, a) => ports.runSubCell(sub, a, goal, plan), { memo, infraRetries: policy.fanOut.infraRetries, infraPatterns: policy.fanOut.infraErrorPatterns, onInfraRetry: ports.onInfraRetry, ...(signal ? { signal } : {}) });
      lanesRun = [...lanesRun.filter((x) => x.lane !== r.lane), r];
      return r;
    };
    const mrPolicy = ports.mapReducePolicy ?? loadMapReducePolicy();
    const waves = [...new Set(lanes.map((l) => l.wave))].sort((x, y) => x - y);
    const decisions: ReturnType<typeof decideMapReduce>[] = [];
    let aggregate: unknown = null;
    let leasesLeft = 0;
    let notStarted: string[] = [];
    // one map-reduce@1 call per dependency wave · a wave with a failed lane ends the fan-out (its dependants never start)
    for (const w of waves) {
      const waveLanes = lanes.filter((l) => l.wave === w);
      const shards = waveLanes.map((l) => ({ id: l.lane, payload: l.lane }));
      const map = await runMapReduceMap({
        shards,
        run: { kind: 'command', argv: ['fleet-decompose-lane', '{shard}'] },
        policy: mrPolicy,
        ...(ports.scalePolicy ? { scalePolicy: ports.scalePolicy } : {}),
        description: `decompose ${goal.cellId ?? goal.id} wave ${w}`,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        ports: {
          localCeiling: policy.fanOut.maxParallelLanes,
          hosts: () => [],
          runLocal: async (env, signal) => {
            const lane = byLane.get(env.argv?.[1] ?? '');
            if (!lane) return { ok: false, output: `unknown lane ${env.argv?.[1] ?? '(none)'}` };
            const r = await runOneLane(lane, signal);
            return { ok: r.ok, output: JSON.stringify(r) };
          },
          runRemote: async () => { throw new Error('decompose lanes run in this process (each sub-cell is its own fleet capsule)'); },
        },
        onProgress: (p) => { void ctx.reportProgress?.({ phase: 'generate', result: { pass: p.done, fail: p.failed }, note: `wave ${w + 1}/${waves.length} · lanes ${p.done + p.failed}/${p.total}` }); },
      });
      aggregate = reduceRows(map.rows, 'aggregate', shards).output;
      leasesLeft += map.leasesLeft;
      const d = decideMapReduce(map, mrPolicy);
      decisions.push(d);
      if (d.outcome !== 'pass') { notStarted = lanes.filter((l) => l.wave > w).flatMap((l) => l.subcells); break; }
    }
    const last = decisions.at(-1);
    const prs = Object.assign({}, ...lanesRun.map((l) => l.prs)) as Record<string, number | null>;
    const autopsy = [
      ...lanesRun.filter((l) => l.autopsy).map((l) => `${l.lane}: ${l.autopsy}${l.skipped.length ? ` · not started: ${l.skipped.join(', ')}` : ''}`),
      ...(notStarted.length ? [`later waves not started: ${notStarted.join(', ')}`] : []),
    ].join(' | ') || null;
    const outcome = !last || last.outcome === 'pass' ? 'pass' : last.outcome === 'cancelled' ? 'cancelled' : 'blocked';
    return { ok: true, outcome, result: { lanes, prs, autopsy, decisions, aggregate, tries: lanesRun.flatMap((l) => l.tries) },
      evidence: { handler: 'fleet-decompose-fanout', lanes: lanes.length, waves: waves.length, wavesRun: decisions.length, leasesLeft } };
  };

  const finalVerify: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const prs = (resultOf(ctx.outputs['fan-out'])?.prs as Record<string, number | null> | undefined) ?? {};
    let r: { verdict: 'pass' | 'fail' | 'unverified'; detail: string };
    try { r = await ports.verifyParent(goal, prs); } catch (e) { r = { verdict: 'unverified', detail: errText(e) }; }
    return { ok: true, outcome: r.verdict, result: { ...r, prs, autopsy: r.verdict === 'fail' ? `parent done-when red after every sub-cell: ${r.detail}` : null },
      evidence: { handler: 'fleet-decompose-final-verify', verdict: r.verdict } };
  };

  const designCard: InProcessHandler = async (ctx) => {
    const goal = goalOf(ctx);
    const s = sizeOf(ctx);
    const verifyOut = resultOf(ctx.outputs['verify-plan']);
    const planReasons = (verifyOut?.ok === false ? verifyOut.reasons as string[] | undefined : undefined) ?? [];
    const questions = s?.questions?.length ? [...s.questions] : planReasons.map((r) => `plan rejected: ${r}`);
    const why = s?.questions?.length ? `open questions in the cell (${s.questions.length})` : `no valid split after ${replans} replans`;
    const title = (goal.goal.split('\n').find((l) => l.trim()) ?? goal.id).trim();
    let r: { ok: boolean; id: string | null; detail: string };
    try { r = await ports.raiseCard({ parent: goal.cellId ?? goal.id, title, questions, why }); } catch (e) { r = { ok: false, id: null, detail: errText(e) }; }
    return r.ok ? { ok: true, outcome: 'raised', result: { card: r.id, questions, why }, evidence: { handler: 'fleet-decompose-design-card', card: r.id } }
      : { ok: false, outcome: 'fail', error: r.detail, evidence: { handler: 'fleet-decompose-design-card' } };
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
  const unregistered = ((resultOf(outputs.register)?.rows as { id: string; ok: boolean; detail: string }[] | undefined) ?? [])
    .filter((r) => !r.ok).map((r) => `${r.id}: ${r.detail}`.slice(0, 200));
  const launchScope = size?.atomic_invariant
    ? `one atomic CORE (${size.atomic_invariant})`
    : `${size?.size_class ?? '?'}${size?.kind === 'subcell' ? ' sub-cell' : ''}`;
  const summary = terminal === 'launch' ? `decompose ${id}: ${launchScope} → launch as is`
    : terminal === 'decomposed' ? `decompose ${id}: ${plan?.subcells.length ?? 0} sub-cells in ${lanes.length} lanes → PRs ${Object.entries(prs).map(([k, v]) => `${k}=${v ?? 'none'}`).join(' ')}`
      : terminal === 'needs-design' ? `decompose ${id}: needs design → decision card ${card ?? '(none)'} · not launched`
        : terminal === 'indivisible' ? `decompose ${id}: big but indivisible — no valid split after ${(resultOf(outputs['verify-plan'])?.replans as number | undefined) ?? '?'} replans (${((resultOf(outputs['verify-plan'])?.reasons as string[] | undefined) ?? []).slice(0, 2).join(' · ')}) → launchable as one capsule (the batch reports whether it ran)`
        : terminal === 'blocked' ? `decompose ${id}: blocked — ${autopsy ?? ''}`
          : `decompose ${id}: needs a person (${run.path.join(' → ')}${run.reason ? ` · ${run.reason}` : ''}${unregistered.length ? ` · board rows not written: ${unregistered.join(' · ')} — no sub-cell launched` : ''})`;
  return { goal: goal.id, terminal, runId: run.runId, path: run.path, size, plan, lanes, prs, card, autopsy, summary: retryCauses.length ? `${summary} · previous errors: ${retryCauses.join(' | ')}` : summary };
}
