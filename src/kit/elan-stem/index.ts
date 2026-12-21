// ELAN-HSC-POOL 조각 2 (SMART-RECEIPT §4.7 · 대표 12-07 «조혈모 세포» · «가볍게 할 수 있는 것부터») — the hematopoietic pool PLAN.
//
// S: graphs/elans/hematopoiesis.yaml declares a light stem body, heavy progenitor lineages (pwa-build · browser · sim), demand
//    signals (cytokines) and recipes; the loader is kit/smart-merge loadHematopoiesisPolicy (#43796). Nothing decided how many
//    cells each lineage should hold or which idle cell a recipe job goes to — the browser lineage computed its own target alone.
// C: without one planner every lineage would grow its own copy of «clamp(min, demand, max) ⊕ idle shrink ⊕ room» (#43785 did).
// Q: one pure decision — targets per lineage, spawn/shrink, which cell differentiates into which recipe, what is refused?
// A: planHematopoiesis (pure · no IO). Target per lineage = clamp(min, ⌈Σ signal × weight⌉ (+ busy), max) under host/budget room;
//    no demand for idle_zero_minutes → back to min (heavy lineages min 0); refuse_hosts cells are refused; one job per cell;
//    a recipe differentiates only an idle cell of its own lineage; the same recipe ⊕ same input past pool.runaway_max inside
//    pool.runaway_window_min is refused (the built-in supervisor — no runaway). A warm worker executes smart-merge in process.
//    An execution failure is recorded without launching a second writer.
// 세 얼굴: 관측 = ledger rows elan.stem.plan · elan.stem.cold-fallback · elan.stem.runaway /
//          판단 근거 = graphs/elans/hematopoiesis.yaml (pool.runaway_*) ⊕ graphs/policies/land-train.yaml intake.repair_body /
//          수복과 인계 = no warm cell or no exec path → the existing cold smart-merge child · runaway → that recipe stops differentiating.
import { loadHematopoiesisPolicy, type HematopoiesisPolicy } from '../smart-merge/index.js';

export interface LineageDecl { readonly min: number; readonly max: number; readonly weights: Readonly<Record<string, number>>; readonly hosts?: readonly string[] }

export interface StemPolicy {
  readonly hosts: readonly string[];
  readonly refuseHosts: readonly string[];
  readonly maxJobsPerCell: number;
  /** pool.reset_on_release: the reset steps a cell runs between jobs (sequential reuse needs them). */
  readonly resetOnRelease: readonly string[];
  /** pool.reset_failure: what happens when a reset step fails — 'terminate' (apoptosis) is the only legal value. */
  readonly resetFailure: 'terminate';
  readonly idleZeroMinutes: number;
  readonly runawayMax: number;
  readonly runawayWindowMin: number;
  /** lineage name → bounds ⊕ signal weights · `stem` first, then the progenitors in declaration order. */
  readonly lineages: Readonly<Record<string, LineageDecl>>;
  /** recipe id → its lineage. */
  readonly recipes: Readonly<Record<string, string>>;
}

const num = (v: unknown, path: string, min = 0): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`Invalid hematopoiesis ${path}: expected number >= ${min}`);
  return v;
};

/** The planner's view of the declared policy. Missing pool.runaway_max / runaway_window_min = error (fail closed). */
export function stemPolicyFrom(p: HematopoiesisPolicy): StemPolicy {
  const pool = p.pool as Record<string, unknown>;
  const stem = p.stem as Record<string, unknown>;
  const cyto = p.cytokines as Record<string, unknown>;
  const signals = (cyto.signals ?? {}) as Record<string, Record<string, number>>;
  const lineages: Record<string, LineageDecl> = { stem: { min: num(stem.min, 'stem.min'), max: num(stem.max, 'stem.max'), weights: signals.stem ?? {} } };
  for (const [name, raw] of Object.entries(p.progenitors as Record<string, Record<string, unknown>>)) {
    const hosts = raw.hosts;
    if (hosts !== undefined && (!Array.isArray(hosts) || hosts.length === 0 || hosts.some(host => typeof host !== 'string' || !(pool.hosts as string[]).includes(host) || (pool.refuse_hosts as string[]).includes(host)))) {
      throw new Error(`Invalid hematopoiesis progenitors.${name}.hosts: expected eligible pool hosts`);
    }
    lineages[name] = { min: num(raw.min, `progenitors.${name}.min`), max: num(raw.max, `progenitors.${name}.max`), weights: signals[name] ?? {}, ...(hosts === undefined ? {} : { hosts: hosts as string[] }) };
  }
  for (const name of Object.keys(signals)) if (!lineages[name]) throw new Error(`Invalid hematopoiesis cytokines.signals.${name}: no such lineage`);
  const recipes: Record<string, string> = {};
  for (const r of p.recipes) {
    if (!lineages[r.lineage]) throw new Error(`Invalid hematopoiesis recipe ${r.id}: lineage ${r.lineage} is not declared`);
    recipes[r.id] = r.lineage;
  }
  const resetOnRelease = pool.reset_on_release as string[];
  if (!Array.isArray(resetOnRelease) || resetOnRelease.length === 0) throw new Error('Invalid hematopoiesis pool.reset_on_release: expected a non-empty list of reset steps');
  const resetFailure = pool.reset_failure;
  if (resetFailure !== 'terminate') throw new Error(`Invalid hematopoiesis pool.reset_failure: expected terminate, got ${String(resetFailure)}`);
  return {
    hosts: pool.hosts as string[], refuseHosts: pool.refuse_hosts as string[], maxJobsPerCell: num(pool.max_jobs_per_cell, 'pool.max_jobs_per_cell', 1),
    resetOnRelease, resetFailure,
    idleZeroMinutes: num(cyto.idle_zero_minutes, 'cytokines.idle_zero_minutes'),
    runawayMax: num(pool.runaway_max, 'pool.runaway_max', 1), runawayWindowMin: num(pool.runaway_window_min, 'pool.runaway_window_min', 1),
    lineages, recipes,
  };
}

export function loadStemPolicy(path?: string | URL): StemPolicy {
  return stemPolicyFrom(path === undefined ? loadHematopoiesisPolicy() : loadHematopoiesisPolicy(path));
}

// ── one lineage's target (the browser lineage delegates here too) ─────────────────────────────────────────────────────────

export interface LineageTargetInput {
  readonly min: number;
  readonly max: number;
  /** ⌈Σ signal × weight⌉ — requests waiting for this lineage. */
  readonly requests: number;
  /** Minutes with no demand. */
  readonly idleMinutes: number;
  readonly idleZeroMinutes: number;
  /** Cells this lineage holds now · of them busy. */
  readonly count: number;
  readonly busy: number;
  /** Remaining capacity on eligible hosts · in the budget (cells). */
  readonly hostRoom: number;
  readonly budgetRoom: number;
  /** false = the host class is not eligible (refuse_hosts / not in hosts) — keep only the busy cells. */
  readonly eligible: boolean;
}

/** target = max(busy, min(limit, max(min, demand))) · demand = busy + requests when asked or idle long enough, else hold count. */
export function lineageTarget(i: LineageTargetInput): { target: number; grow: number; cool: number } {
  const limit = Math.min(i.max, i.count + Math.max(0, i.hostRoom), i.count + Math.max(0, i.budgetRoom));
  const demand = i.requests > 0 || i.idleMinutes >= i.idleZeroMinutes ? i.busy + i.requests : i.count;
  const target = i.eligible ? Math.max(i.busy, Math.min(limit, Math.max(i.min, demand))) : i.busy;
  return { target, grow: Math.max(0, target - i.count), cool: Math.max(0, i.count - target) };
}

export const requestsFor = (weights: Readonly<Record<string, number>>, signals: Readonly<Record<string, number>>): number =>
  Math.ceil(Object.entries(weights).reduce((s, [k, w]) => s + Math.max(0, signals[k] ?? 0) * w, 0));

// ── the whole pool ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StemCell { readonly id: string; readonly lineage: string; readonly host: string; readonly hostClass: string; readonly jobs: number }
export interface StemJob { readonly recipe: string; readonly input: string }
export interface Differentiation { readonly at: number; readonly recipe: string; readonly input: string }

export interface PlanInput {
  readonly policy: StemPolicy;
  /** Demand signals by name (needs_merge · stale_touch_over_threshold · browser_requests …). */
  readonly signals: Readonly<Record<string, number>>;
  readonly cells: readonly StemCell[];
  readonly jobs: readonly StemJob[];
  /** Recent differentiations (the runaway supervisor's memory). */
  readonly history: readonly Differentiation[];
  readonly nowMs: number;
  /** When demand was last seen (ms) · null = never. */
  readonly lastDemandMs: number | null;
  /** Free cells the hosts / budget can still take (default: unlimited). */
  readonly hostRoom?: number;
  readonly budgetRoom?: number;
  /** The class new cells would be placed on (default: the first pool host class). */
  readonly placeClass?: string;
}

export interface PoolPlan {
  readonly targets: Readonly<Record<string, number>>;
  readonly spawn: readonly { lineage: string; n: number }[];
  /** Placement class for each requested spawn; the executor must honor this class. */
  readonly spawnHosts: Readonly<Record<string, string>>;
  readonly shrink: readonly string[];
  readonly differentiate: readonly { cellId: string; recipe: string; input: string }[];
  readonly refuse: readonly { cellId?: string; recipe?: string; input?: string; why: string }[];
  /** Jobs with no idle cell of their lineage this tick (they wait for a spawned cell). */
  readonly waiting: readonly StemJob[];
}

/** Pure: one tick of the pool — no IO, same input ⇒ same plan. */
export function planHematopoiesis(i: PlanInput): PoolPlan {
  const p = i.policy;
  const eligibleClass = (c: string, lineage?: string): boolean => p.hosts.includes(c) && !p.refuseHosts.includes(c) && (!lineage || !p.lineages[lineage]?.hosts || p.lineages[lineage]!.hosts!.includes(c));
  const refuse: { cellId?: string; recipe?: string; input?: string; why: string }[] = [];
  const usable = i.cells.filter((c) => {
    if (eligibleClass(c.hostClass)) return true;
    refuse.push({ cellId: c.id, why: `host ${c.host} (${c.hostClass}) is not a pool host — refuse_hosts ${p.refuseHosts.join(',')}` });
    return false;
  });
  const idleMinutes = i.lastDemandMs === null ? Number.POSITIVE_INFINITY : Math.max(0, (i.nowMs - i.lastDemandMs) / 60_000);
  const targets: Record<string, number> = {};
  const spawn: { lineage: string; n: number }[] = [];
  const spawnHosts: Record<string, string> = {};
  const shrink: string[] = [];
  let hostRoom = Math.max(0, i.hostRoom ?? Number.POSITIVE_INFINITY);
  let budgetRoom = Math.max(0, i.budgetRoom ?? Number.POSITIVE_INFINITY);
  for (const [name, decl] of Object.entries(p.lineages)) {
    const placeClass = i.placeClass ?? decl.hosts?.[0] ?? p.hosts[0] ?? '';
    const mine = usable.filter((c) => c.lineage === name);
    const busy = mine.filter((c) => c.jobs > 0).length;
    const jobDemand = i.jobs.filter((j) => p.recipes[j.recipe] === name).length;
    const requests = Math.max(requestsFor(decl.weights, i.signals), jobDemand);
    const t = lineageTarget({
      min: decl.min, max: decl.max, requests, idleMinutes, idleZeroMinutes: p.idleZeroMinutes, count: mine.length, busy,
      hostRoom, budgetRoom, eligible: eligibleClass(placeClass, name),
    });
    hostRoom -= t.grow;
    budgetRoom -= t.grow;
    targets[name] = t.target;
    if (t.grow) { spawn.push({ lineage: name, n: t.grow }); spawnHosts[name] = placeClass; }
    if (t.cool) shrink.push(...mine.filter((c) => c.jobs === 0).slice(0, t.cool).map((c) => c.id));
  }
  // differentiate: one job per idle cell of the recipe's lineage · the runaway supervisor first
  const windowMs = p.runawayWindowMin * 60_000;
  const seen = new Map<string, number>();
  for (const d of i.history) if (i.nowMs - d.at < windowMs) seen.set(`${d.recipe}\0${d.input}`, (seen.get(`${d.recipe}\0${d.input}`) ?? 0) + 1);
  const idle = new Map<string, StemCell[]>();
  for (const c of usable) if (c.jobs < p.maxJobsPerCell && !shrink.includes(c.id)) idle.set(c.lineage, [...(idle.get(c.lineage) ?? []), c]);
  const differentiate: { cellId: string; recipe: string; input: string }[] = [];
  const waiting: StemJob[] = [];
  for (const j of i.jobs) {
    const lineage = p.recipes[j.recipe];
    if (!lineage) { refuse.push({ recipe: j.recipe, input: j.input, why: `recipe ${j.recipe} is not declared` }); continue; }
    const k = `${j.recipe}\0${j.input}`;
    if ((seen.get(k) ?? 0) >= p.runawayMax) {
      refuse.push({ recipe: j.recipe, input: j.input, why: `runaway: ${j.recipe} on ${j.input} differentiated ${seen.get(k)}× in ${p.runawayWindowMin} min (max ${p.runawayMax})` });
      continue;
    }
    const cell = idle.get(lineage)?.shift();
    if (!cell) { waiting.push(j); continue; }
    differentiate.push({ cellId: cell.id, recipe: j.recipe, input: j.input });
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  return { targets, spawn, spawnHosts, shrink, differentiate, refuse, waiting };
}

export interface CytokineObservation {
  readonly nowMs: number;
  readonly lastDemandMs: number | null;
  readonly zeroSinceMs?: number | null;
  readonly signals: Readonly<Record<string, number>>;
  readonly cells: readonly StemCell[];
  readonly hostRoom: number;
  readonly budgetRoom: number;
}

export interface CytokineTickPorts {
  readonly root: string;
  readonly observe: (input?: unknown) => Promise<CytokineObservation>;
  readonly apply: (plan: PoolPlan, lastDemandMs: number, zeroSinceMs: number | null) => Promise<void>;
  readonly event?: { readonly eventId: string; readonly type: string; readonly dedupeKey: string; readonly at: string; readonly payload: Readonly<Record<string, unknown>> };
}

/** Run one declared supervisor graph against the caller's observation and execution ports. */
export async function runCytokineTick(ports: CytokineTickPorts): Promise<{ readonly path: readonly string[] }> {
  const { fileURLToPath } = await import('node:url');
  const { runGraph } = await import('../../graph-runner/runner.js');
  const policy = loadStemPolicy();
  let observed: CytokineObservation | undefined;
  let plan: PoolPlan | undefined;
  let lastDemandMs: number | undefined;
  let zeroSinceMs: number | null = null;
  const ok = () => ({ ok: true, outcome: 'ok' });
  const fail = (error: string) => ({ ok: false, outcome: 'fail', error });
  const handlers = {
    'cytokine-observe': async (context: import('../../graph-runner/in-process-registry.js').InProcessHandlerContext) => {
      observed = await ports.observe(context.graphInput ?? context.input);
      const values = [observed.nowMs, observed.hostRoom, observed.budgetRoom, ...Object.values(observed.signals)];
      if (values.some(v => !Number.isFinite(v) || v < 0) || !Number.isSafeInteger(observed.hostRoom) || !Number.isSafeInteger(observed.budgetRoom) ||
          new Set(observed.cells.map(cell => cell.id)).size !== observed.cells.length ||
          observed.cells.some(cell => !cell.id || !policy.lineages[cell.lineage] || !Number.isSafeInteger(cell.jobs) || cell.jobs < 0) ||
          (observed.lastDemandMs !== null && (!Number.isFinite(observed.lastDemandMs) || observed.lastDemandMs > observed.nowMs || observed.lastDemandMs < 0)) ||
          (observed.zeroSinceMs != null && (!Number.isFinite(observed.zeroSinceMs) || observed.zeroSinceMs > observed.nowMs || observed.zeroSinceMs < 0 || (observed.lastDemandMs !== null && observed.zeroSinceMs < observed.lastDemandMs)))) return fail('invalid cytokine observation');
      const hasDemand = Object.values(observed.signals).some(v => v > 0);
      lastDemandMs = hasDemand ? observed.nowMs : observed.lastDemandMs ?? observed.nowMs;
      zeroSinceMs = hasDemand ? null : observed.zeroSinceMs ?? observed.nowMs;
      return ok();
    },
    'cytokine-judge': () => {
      if (!observed || lastDemandMs === undefined) return fail('missing observation');
      plan = planHematopoiesis({ policy, ...observed, lastDemandMs: zeroSinceMs ?? observed.nowMs, jobs: [], history: [] });
      return ok();
    },
    'cytokine-gate': () => {
      if (!observed || !plan) return fail('missing plan');
      const growth = plan.spawn.reduce((sum, item) => sum + item.n, 0);
      if (growth > observed.hostRoom || growth > observed.budgetRoom || plan.spawn.some(item => !Number.isSafeInteger(item.n) || item.n < 0) ||
          plan.shrink.some(id => !observed!.cells.some(cell => cell.id === id && cell.jobs === 0))) return fail('pool limits or execution conditions failed');
      return ok();
    },
    'cytokine-apply': async () => {
      if (!plan || lastDemandMs === undefined) return fail('missing approved plan');
      await ports.apply(plan, lastDemandMs, zeroSinceMs);
      return ok();
    },
  };
  const graphPath = fileURLToPath(new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url));
  let run: Awaited<ReturnType<typeof runGraph>>;
  if (ports.event) {
    const { dispatchDeclaredGraphExternalEvent } = await import('../../graph-runner/graph-events.js');
    const result = await dispatchDeclaredGraphExternalEvent(graphPath, ports.event, {
      registryRoot: ports.root, stateRoot: ports.root, runRoot: ports.root,
      graphRunOptions: { quiet: true, deps: { root: ports.root, inProcessHandlers: handlers } },
    });
    if (result.disposition !== 'started' || !result.state) throw new Error(`cytokine event not started: ${result.disposition}`);
    run = result.state;
  } else {
    run = await runGraph(graphPath, { quiet: true, input: {}, deps: { root: ports.root, inProcessHandlers: handlers } });
  }
  if (run.status !== 'done' || run.path.at(-1) !== 'done') throw new Error(`cytokine graph failed: ${run.status} ${run.path.join(' → ')}`);
  return { path: run.path };
}

// ── cell reset on release: sequential reuse · apoptosis on reset failure (ELAN-HSC-POOL-4) ───────────────────────────────

export type ResetStepFn = (cell: StemCell, step: string) => Promise<void> | void;

export interface ResetOutcome {
  readonly cellId: string;
  /** 'reused' = every reset step ran · 'apoptosis' = a reset step failed and reset_failure:terminate killed the cell. */
  readonly outcome: 'reused' | 'apoptosis';
  readonly failedStep?: string;
  readonly error?: string;
}

/**
 * pool.reset_on_release — the price of sequential recipe reuse: a differentiated cell runs every reset step
 * (clean_worktree · revoke_temporary_credentials · record_state) between jobs before it may take another recipe.
 * A reset step that throws ⇒ pool.reset_failure:terminate ⇒ apoptosis — the cell is removed, never reused,
 * and the failure is reported (never swallowed: a cell that cannot clean itself is not a warm cell anymore).
 */
export async function resetCell(c: StemCell, policy: StemPolicy, step: ResetStepFn, ledger?: (row: Record<string, unknown>) => void): Promise<ResetOutcome> {
  for (const s of policy.resetOnRelease) {
    try {
      await step(c, s);
    } catch (e) {
      const error = String(e instanceof Error ? e.message : e).slice(0, 240);
      ledger?.({ event: 'elan.stem.apoptosis', cell: c.id, lineage: c.lineage, step: s, error });
      return { cellId: c.id, outcome: 'apoptosis', failedStep: s, error };
    }
  }
  ledger?.({ event: 'elan.stem.reset', cell: c.id, lineage: c.lineage, steps: policy.resetOnRelease });
  return { cellId: c.id, outcome: 'reused' };
}

// ── the train's needs-merge repair edge (intake.repair_body) ──────────────────────────────────────────────────────────────

export type RepairFn = (car: { pr: number; head: string }) => Promise<{ outcome: string; head?: string; detail?: string }>;

export interface StemRepairDeps {
  readonly body: 'stem' | 'cold';
  readonly policy: () => StemPolicy;
  /** Warm cells the pool holds. */
  readonly cells: () => readonly StemCell[];
  /** Whether a differentiated cell can actually run the recipe (the exec path · ELAN-HSC-EXEC-PATH). */
  readonly execPath: false | ((cell: StemCell, car: Parameters<RepairFn>[0]) => ReturnType<RepairFn>);
  readonly ledger: (row: Record<string, unknown>) => void;
  readonly now: () => number;
}

/** Wrap the cold smart-merge repair: with `stem` the pool plan decides first (recorded), only unplaced work goes cold. */
export function stemRepair(cold: RepairFn, d: StemRepairDeps): RepairFn {
  if (d.body === 'cold') return cold;
  const busy = new Set<string>();
  const history: Differentiation[] = [];
  let inFlight = 0;
  let lastDemandMs: number | null = null;
  return async (car) => {
    const nowMs = d.now();
    inFlight++;
    lastDemandMs = nowMs;
    try {
      // The runaway key is the PR, not pr@head: serve never re-sends the same head (repairedHead), a repair loop shows up as new
      // heads of one PR (#43885 review r1). The memory keeps only the runaway window (a long-running serve must not grow it).
      const input = String(car.pr);
      let cells: readonly StemCell[];
      let plan: PoolPlan;
      let policy: StemPolicy;
      try {
        policy = d.policy();
        while (history.length && nowMs - history[0]!.at >= policy.runawayWindowMin * 60_000) history.shift();
        cells = d.cells().filter(c => !busy.has(c.id));
        plan = planHematopoiesis({ policy, signals: { needs_merge: inFlight }, cells, jobs: [{ recipe: 'smart-merge', input }], history, nowMs, lastDemandMs });
      } catch (e) {
        // The plan is an added layer — a broken policy must never stop the repair itself (#43885 review r1): record and go cold.
        d.ledger({ event: 'elan.stem.plan-error', pr: car.pr, head: car.head, error: String(e instanceof Error ? e.message : e).slice(0, 240) });
        return await cold(car);
      }
      const diff = plan.differentiate[0];
      const runaway = plan.refuse.find((r) => r.recipe === 'smart-merge');
      d.ledger({ event: 'elan.stem.plan', pr: car.pr, head: car.head, recipe: 'smart-merge', targets: plan.targets,
        decision: runaway ? 'refused' : diff ? 'differentiate' : 'no-warm-cell', ...(diff ? { cell: diff.cellId } : {}), ...(plan.spawn.length ? { spawn: plan.spawn } : {}) });
      if (runaway) {
        d.ledger({ event: 'elan.stem.runaway', pr: car.pr, head: car.head, why: runaway.why });
        return { outcome: 'refused', detail: runaway.why };
      }
      history.push({ at: nowMs, recipe: 'smart-merge', input });
      const cell = cells.find(c => c.id === diff?.cellId);
      if (cell && d.execPath) {
        busy.add(cell.id);
        try {
          const result = await d.execPath(cell, car);
          d.ledger({ event: 'elan.stem.executed', cell: cell.id, pr: car.pr, ...result });
          return result;
        } catch (error) {
          const detail = String(error).slice(0, 240);
          d.ledger({ event: 'elan.stem.exec-error', cell: cell.id, pr: car.pr, detail });
          return { outcome: 'refused', detail };
        } finally { busy.delete(cell.id); }
      }
      d.ledger({ event: 'elan.stem.cold-fallback', pr: car.pr, head: car.head, reason: diff ? 'execution unavailable' : 'no warm stem cell' });
      return await cold(car);
    } finally { inFlight--; }
  };
}
