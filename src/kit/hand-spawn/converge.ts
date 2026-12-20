// HAND-SPAWN-CLI PR2 — GUARDIAN 수렴 (0.4.4 P0 · 대표 12-02 «COS = 연방 용량 결정 · 수호자 = 공급»).
//
// S: PR1 made one hand a one-line `eln hand spawn`, but someone still has to decide how many and run it.
// C: the number belongs to COS (the federation capacity knob — #42005 adopts it inside the signed caps); GUARDIAN is the supplier;
//    neither a person nor a fixed YAML number should move it, and a convergence that stops a hand mid-turn or stops a hand it did not
//    open would hurt more than it helps.
// Q: one tick that reads the decided number and moves the live hands toward it, safely?
// A: `planConverge` (pure) — desired < 0 (no decision) = nothing · fewer → spawn up to step_max · more → stop only hands this door
//    spawned (managed ledger) that are idle and hold no cell · `runConverge` executes the plan through injected spawn / stop (the
//    kit's own spawnHand / stopHand live) and returns the snapshot GUARDIAN's KPI reads.
// 세 얼굴: 관측 = {stateRoot}/loop-agents/guardian/hand-converge.json (desired · live · gap · moves) ⊕ the managed ledger ·
//          판단 근거 = the op-phase knob in force ⊕ hand-spawn.yaml converge ⊕ llm/mix.yaml weights · 수복과 인계 = a refused host is
//          skipped for the next · a refused stop (mid-turn) waits for the next tick · every move is one ledger row.

export interface ConvergePolicy {
  readonly knob: string;
  readonly desiredDefault: number;
  readonly stepMax: number;
  readonly modelsUse: string;
  readonly models: readonly string[];
  readonly claimWaitMin: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** hand-spawn.yaml `converge:` — invalid values throw with their key. */
export function parseConvergePolicy(doc: unknown): ConvergePolicy {
  const c = isObj(doc) && isObj(doc.converge) ? doc.converge : null;
  if (!c) throw new Error('hand-spawn policy: converge must be a map');
  const num = (k: string, min: number) => { const v = c[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`hand-spawn policy: converge.${k} must be a number ≥ ${min}`); return v; };
  if (typeof c.knob !== 'string' || !/^[a-z][a-z0-9_]*$/.test(c.knob)) throw new Error('hand-spawn policy: converge.knob must be a knob name');
  if (typeof c.models_use !== 'string' || !c.models_use.trim()) throw new Error('hand-spawn policy: converge.models_use must name a llm/mix.yaml use');
  if (!Array.isArray(c.models) || !c.models.length || !c.models.every((m) => typeof m === 'string')) throw new Error('hand-spawn policy: converge.models must list model words');
  return { knob: c.knob, desiredDefault: num('desired_default', -1), stepMax: num('step_max', 1), modelsUse: c.models_use, models: c.models as string[], claimWaitMin: num('claim_wait_min', 0) };
}

export interface LiveHand { readonly seat: string; readonly host: string; readonly working: boolean }
export interface ConvergePlan { readonly desired: number; readonly live: number; readonly gap: number; readonly spawn: number; readonly stop: readonly string[]; readonly why: string }

/** Pure: how many to open, which to close. */
export function planConverge(input: { desired: number; live: readonly LiveHand[]; managed: ReadonlySet<string>; openCell: (seat: string) => string | null; stepMax: number }): ConvergePlan {
  const live = input.live.length;
  if (!Number.isFinite(input.desired) || input.desired < 0) return { desired: input.desired, live, gap: 0, spawn: 0, stop: [], why: 'no desired hand count in force (knob not decided) — nothing moves' };
  const gap = Math.round(input.desired) - live;
  if (gap > 0) { const n = Math.min(gap, input.stepMax); return { desired: input.desired, live, gap, spawn: n, stop: [], why: `${live} < ${input.desired} — spawn ${n}` }; }
  if (gap < 0) {
    const idle = input.live.filter((h) => input.managed.has(h.seat) && !h.working && !input.openCell(h.seat)).map((h) => h.seat).sort().reverse();
    const stop = idle.slice(0, Math.min(-gap, input.stepMax));
    return { desired: input.desired, live, gap, spawn: 0, stop, why: `${live} > ${input.desired} — stop ${stop.length} (idle · no cell · spawned here: ${idle.length})` };
  }
  return { desired: input.desired, live, gap: 0, spawn: 0, stop: [], why: `${live} = ${input.desired}` };
}

/** Weighted draw of a model word (mix weights limited to the allowed words · seeded) · no mix row (null) → the first allowed
 *  word · LLM-CURVE-BYPASS-PATHS: a mix row whose every allowed word weighs 0 (the usage curve turned them off) → null, never a
 *  silent first-word spawn. */
export function pickModel(weights: Readonly<Record<string, number>> | null, allowed: readonly string[], seed: string): string | null {
  const w = allowed.map((m) => [m, Math.max(0, weights?.[m] ?? 0)] as const).filter(([, x]) => x > 0);
  if (!w.length) return weights === null ? allowed[0]! : null;
  let h = 2166136261; for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  let r = (h / 4294967296) * w.reduce((n, [, x]) => n + x, 0);
  for (const [m, x] of w) { if ((r -= x) < 0) return m; }
  return w[w.length - 1]![0];
}

/** Hosts to try, fewest live hands first (ties keep the declared order). */
export function hostOrder(hosts: readonly string[], live: readonly LiveHand[]): string[] {
  const count = (h: string) => live.filter((x) => x.host === h).length;
  return hosts.map((h, i) => ({ h, i, n: count(h) })).sort((a, b) => a.n - b.n || a.i - b.i).map((x) => x.h);
}

export interface ConvergeDeps {
  desired(): number;
  live(): Promise<readonly LiveHand[] | null>;
  managed(): ReadonlySet<string>;
  openCell(seat: string): string | null;
  hosts(): readonly string[];
  weights(): Readonly<Record<string, number>> | null;
  spawn(host: string, model: string): Promise<{ readonly outcome: string; readonly seat?: string; readonly line: string }>;
  stop(seat: string): Promise<{ readonly outcome: string; readonly line: string }>;
  /** One managed-ledger row (spawned / stopped by this door). */
  record(row: { readonly event: 'spawned' | 'stopped'; readonly seat: string; readonly host?: string; readonly model?: string }): void;
  now(): Date;
}

export interface ConvergeSnapshot {
  readonly at: string; readonly desired: number; readonly live: number | null; readonly gap: number; readonly why: string;
  readonly spawned: readonly string[]; readonly stopped: readonly string[]; readonly refused: readonly string[];
}

/** One tick: plan → spawn (host by host until one opens) → stop (turn boundary) → snapshot. */
export async function runConverge(policy: ConvergePolicy, deps: ConvergeDeps): Promise<ConvergeSnapshot> {
  const at = deps.now().toISOString();
  const desired = deps.desired();
  const live = await deps.live();
  if (!live) return { at, desired, live: null, gap: 0, why: 'els did not answer — live hands unknown, nothing moves', spawned: [], stopped: [], refused: [] };
  const plan = planConverge({ desired, live, managed: deps.managed(), openCell: (s) => deps.openCell(s), stepMax: policy.stepMax });
  const spawned: string[] = []; const stopped: string[] = []; const refused: string[] = [];
  const allowed = policy.models;
  const placed: LiveHand[] = [...live];
  for (let i = 0; i < plan.spawn; i++) {
    const model = pickModel(deps.weights(), allowed, `${at}#${i}`);
    if (model === null) { refused.push(`every allowed model weighs 0 in the mix (usage curve) — ${allowed.join(' · ')}`); break; }
    let opened = false;
    for (const host of hostOrder(deps.hosts(), placed)) {
      const r = await deps.spawn(host, model);
      if ((r.outcome === 'spawned' || r.outcome === 'spawned-no-claim') && r.seat) {
        deps.record({ event: 'spawned', seat: r.seat, host, model }); spawned.push(`${r.seat}@${host}·${model}`);
        placed.push({ seat: r.seat, host, working: false }); opened = true; break;
      }
      refused.push(`${host}·${model}: ${r.line.slice(0, 120)}`);
    }
    if (!opened) break; // every host said no — the next tick tries again
  }
  for (const seat of plan.stop) {
    const r = await deps.stop(seat);
    if (r.outcome === 'stopped') { deps.record({ event: 'stopped', seat }); stopped.push(seat); } else refused.push(`stop ${seat}: ${r.line.slice(0, 120)}`);
  }
  const liveAfter = live.length + spawned.length - stopped.length;
  return { at, desired, live: live.length, gap: desired < 0 ? 0 : Math.abs(Math.round(desired) - liveAfter), why: plan.why, spawned, stopped, refused };
}

/** The managed set from ledger rows (last event per seat wins). */
export function managedFrom(rows: readonly { event: string; seat: string }[]): Set<string> {
  const last = new Map<string, string>();
  for (const r of rows) last.set(r.seat.toUpperCase(), r.event);
  return new Set([...last].filter(([, e]) => e === 'spawned').map(([s]) => s));
}
