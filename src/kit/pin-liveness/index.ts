// kit/pin-liveness — PIN-LIVENESS (대표 11-29 22:2x «중간 이탈·마무리 안 됐을 때 맵만 계속 칠해져 있으면 지금 draft PR 과 같은 사태 ·
// 둘 다 같은 꼴로 이 피닝 현상을 해소» · 22:4x «이 안에 워크트리도 · git refs 도»).
//
// S: things that say «someone is on this» stay painted after the someone left — draft PRs nobody finishes, work blocks, cell
//    leases, old registry rows, open hands in the pool, and (measured 11-29) 1,434 worktrees · 1,490 local branches · special
//    refs like train-manager/pr/<n>. Each holder kept its own «is it still alive?» rule, or none.
// C: a pin only means something while there is fresh evidence behind it. Without that evidence it must fade, and once it has
//    faded the holder's own door has to dispose of it (return the cell · triage the PR · run the hand return ritual · delete or
//    archive the ref). An end ritual (tab closed · released · cell green · landed) removes it at once.
// Q: what is the one shared rule every pin holder can call instead of writing its own?
// A: this kit — `judgePin` (evidence → weight · state) and `sweepPins` (many pins → kept / decaying / suspect / ended ⊕ the
//    caller's dispose for each suspect). The kind's numbers (grace · half-life · suspect threshold) live in policy.yaml. The
//    target kind, the evidence function and the dispose function are the caller's (`PinSpec`). Specs for worktrees, branches
//    and special refs ship here as PLANNERS (they return what the dispose would do · the real removal is the next PR).
//
// 세 얼굴: 관측 = every `PinVerdict` (kind · id · state · weight · idle minutes · freshest evidence) the caller shows (e.g. `eln land
//          overlap`) / 판단 근거 = policy.yaml (grace_min · half_life_min · suspect_below · unknown_weight per kind) ⊕ the caller's
//          evidence timestamps only (no prose) / 수복과 인계 = the caller's dispose port (its existing door) runs once per suspect
//          per sweep; a throwing dispose is reported, never fatal · «unknown» evidence never disposes (a read fault is not an exit).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LivenessRule {
  readonly graceMin: number; readonly halfLifeMin: number; readonly suspectBelow: number; readonly unknownWeight: number;
  /** PIN-LIVENESS-ONE — an optional hard deadline (minutes idle): at or past it the pin is suspect whatever its weight. The
   *  deadline-style holders (work block clock · hand pool rows · cell leases) keep their own number this way. */
  readonly expireMin?: number;
  /** true = suspect only strictly past expireMin (`>`), the hand pool's boundary; default inclusive (`>=`). */
  readonly expireStrict?: boolean;
}
export interface LivenessPolicy { readonly kinds: Readonly<Record<string, LivenessRule>> }
export const LIVENESS_POLICY_PATH = join(import.meta.dir, 'policy.yaml');

const nonNeg = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const unit = (v: unknown): number | null => { const n = nonNeg(v); return n !== null && n <= 1 ? n : null; };

/** Parse policy.yaml. Every field of every kind is required (fail-closed: no silent default). */
export function parseLivenessPolicy(text: string): LivenessPolicy {
  const y = parse(text) as { schema?: unknown; kinds?: unknown } | null;
  if (!y || y.schema !== 'pin-liveness-policy/1') throw new Error('pin-liveness policy: schema must be pin-liveness-policy/1');
  if (!y.kinds || typeof y.kinds !== 'object' || Array.isArray(y.kinds)) throw new Error('pin-liveness policy: kinds (mapping) required');
  const kinds: Record<string, LivenessRule> = {};
  for (const [k, raw] of Object.entries(y.kinds as Record<string, unknown>)) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const graceMin = nonNeg(r.grace_min); const halfLifeMin = nonNeg(r.half_life_min); const suspectBelow = unit(r.suspect_below); const unknownWeight = unit(r.unknown_weight);
    if (graceMin === null || !halfLifeMin || suspectBelow === null || unknownWeight === null)
      throw new Error(`pin-liveness policy: kinds.${k} needs grace_min ≥ 0 · half_life_min > 0 · suspect_below 0..1 · unknown_weight 0..1`);
    const expireMin = r.expire_min === undefined ? undefined : nonNeg(r.expire_min);
    if (expireMin === null) throw new Error(`pin-liveness policy: kinds.${k}.expire_min must be a number ≥ 0`);
    if (r.expire_strict !== undefined && typeof r.expire_strict !== 'boolean') throw new Error(`pin-liveness policy: kinds.${k}.expire_strict must be true/false`);
    kinds[k] = { graceMin, halfLifeMin, suspectBelow, unknownWeight, ...(expireMin !== undefined ? { expireMin } : {}), ...(r.expire_strict === true ? { expireStrict: true } : {}) };
  }
  if (!Object.keys(kinds).length) throw new Error('pin-liveness policy: no kinds');
  return { kinds };
}

export function loadLivenessPolicy(path = LIVENESS_POLICY_PATH): LivenessPolicy { return parseLivenessPolicy(readFileSync(path, 'utf8')); }

export function ruleOf(p: LivenessPolicy, kind: string): LivenessRule {
  const r = p.kinds[kind];
  if (!r) throw new Error(`pin-liveness policy: no rule for kind ${kind}`);
  return r;
}

// ── the rule ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One piece of «still alive» evidence: where it came from and when (null = that source was read and has nothing). */
export interface Evidence { readonly source: string; readonly atMs: number | null }
export type PinState = 'live' | 'decaying' | 'suspect' | 'ended' | 'unknown';
export interface PinVerdict {
  readonly kind: string; readonly id: string; readonly state: PinState;
  /** 0..1 — multiply whatever the pin weighs by this. ended = 0. */
  readonly weight: number;
  /** Minutes since the freshest evidence (null = none readable). */
  readonly idleMin: number | null;
  /** The freshest evidence's source · the end ritual that removed it · «no evidence». */
  readonly basis: string;
}

/** The target kinds a spec describes (the caller's type) — a kind name of policy.yaml, an id, the evidence, the end ritual. */
export interface PinSpec<T> {
  kind(t: T): string;
  id(t: T): string;
  /** Every alive-evidence source of this pin; an empty list = unknown. */
  evidence(t: T): readonly Evidence[];
  /** An end ritual seen (tab closed · released · cell green · landed / closed) → its name; null = not ended. */
  ended?(t: T): string | null;
}

/** The weight of a pin idle `idleMin` minutes under `rule`: 1 inside the grace, then halving every half-life. */
export function decayWeight(idleMin: number, rule: LivenessRule): number {
  if (idleMin <= rule.graceMin) return 1;
  return Math.pow(0.5, (idleMin - rule.graceMin) / rule.halfLifeMin);
}

/** A deadline-only rule for a caller that owns its own minutes (full weight until `expireMin`, then suspect). */
export function deadlineRule(expireMin: number, opts: { strict?: boolean; unknownWeight?: number } = {}): LivenessRule {
  return { graceMin: Number.isFinite(expireMin) ? Math.max(0, expireMin) : Number.MAX_VALUE, halfLifeMin: Number.MAX_VALUE, suspectBelow: 0, unknownWeight: opts.unknownWeight ?? 1, expireMin, ...(opts.strict ? { expireStrict: true } : {}) };
}

/** Judge one pin. Pure. */
export function judgePin<T>(t: T, spec: PinSpec<T>, policy: LivenessPolicy, nowMs: number): PinVerdict {
  const kind = spec.kind(t);
  return judgePinWith(t, spec, ruleOf(policy, kind), nowMs);
}

/** Judge one pin under an explicit rule (a caller that keeps its own minutes · {@link deadlineRule}). Pure. */
export function judgePinWith<T>(t: T, spec: PinSpec<T>, rule: LivenessRule, nowMs: number): PinVerdict {
  const kind = spec.kind(t); const id = spec.id(t);
  const end = spec.ended?.(t) ?? null;
  if (end) return { kind, id, state: 'ended', weight: 0, idleMin: null, basis: end };
  const seen = spec.evidence(t).filter((e): e is Evidence & { atMs: number } => typeof e.atMs === 'number' && Number.isFinite(e.atMs));
  if (!seen.length || !Number.isFinite(nowMs)) return { kind, id, state: 'unknown', weight: rule.unknownWeight, idleMin: null, basis: 'no evidence' };
  const freshest = seen.reduce((a, b) => (b.atMs > a.atMs ? b : a));
  const idleMin = Math.max(0, (nowMs - freshest.atMs) / 60_000);
  const weight = decayWeight(idleMin, rule);
  const expired = rule.expireMin !== undefined && (rule.expireStrict ? idleMin > rule.expireMin : idleMin >= rule.expireMin);
  const state: PinState = expired ? 'suspect' : weight >= 1 ? 'live' : weight < rule.suspectBelow ? 'suspect' : 'decaying';
  return { kind, id, state, weight: expired ? Math.min(weight, rule.suspectBelow) : weight, idleMin, basis: freshest.source };
}

export interface SweepResult<T> {
  readonly verdicts: ReadonlyMap<string, PinVerdict>;
  /** live ⊕ decaying ⊕ unknown — still on the map, at their weight. */
  readonly kept: readonly T[];
  readonly suspects: ReadonlyArray<{ readonly item: T; readonly verdict: PinVerdict }>;
  readonly ended: ReadonlyArray<{ readonly item: T; readonly verdict: PinVerdict }>;
  /** What each suspect's dispose returned (its plan or its door's answer) · a throw = { error }. */
  readonly disposed: ReadonlyArray<{ readonly id: string; readonly result: unknown }>;
}

/** Judge many pins. Each suspect goes through `dispose` once (the caller's existing door · or a planner). Never throws for a
 *  dispose fault (it is reported in `disposed`). */
export function sweepPins<T>(items: readonly T[], spec: PinSpec<T>, policy: LivenessPolicy, nowMs: number, dispose?: (t: T, v: PinVerdict) => unknown): SweepResult<T> {
  const verdicts = new Map<string, PinVerdict>();
  const kept: T[] = []; const suspects: Array<{ item: T; verdict: PinVerdict }> = []; const ended: Array<{ item: T; verdict: PinVerdict }> = [];
  const disposed: Array<{ id: string; result: unknown }> = [];
  for (const t of items) {
    const v = judgePin(t, spec, policy, nowMs);
    verdicts.set(v.id, v);
    if (v.state === 'ended') ended.push({ item: t, verdict: v });
    else if (v.state === 'suspect') {
      suspects.push({ item: t, verdict: v });
      if (dispose) { try { disposed.push({ id: v.id, result: dispose(t, v) }); } catch (e) { disposed.push({ id: v.id, result: { error: e instanceof Error ? e.message : String(e) } }); } }
    } else kept.push(t);
  }
  return { verdicts, kept, suspects, ended, disposed };
}

// ── git debris kinds (API ⊕ planners · the real removal is the next PR) ─────────────────────────────────────────────

/** A linked worktree as the caller measured it (kit/hand-release describeWorktree fields ⊕ the owner tab and PR facts). */
export interface WorktreeFacts {
  readonly path: string; readonly branch: string | null; readonly owner: string | null;
  /** owner seat's tab: last activity (ms) · null = no tab seen · `closed` = the tab is gone (an end ritual only if released too). */
  readonly ownerTabAtMs: number | null;
  readonly lastCommitMs: number | null; readonly lastChangeMs: number | null;
  readonly openPrUpdatedMs: number | null;
  readonly dirty: boolean; readonly unpushed: number;
  /** the hand return ritual already ran for it (kit/hand-release rituals ledger) */
  readonly released: boolean;
}
export const worktreeSpec: PinSpec<WorktreeFacts> = {
  kind: () => 'worktree',
  id: (w) => `worktree:${w.path}`,
  evidence: (w) => [{ source: 'owner-tab', atMs: w.ownerTabAtMs }, { source: 'commit', atMs: w.lastCommitMs }, { source: 'change', atMs: w.lastChangeMs }, { source: 'open-pr', atMs: w.openPrUpdatedMs }],
  ended: (w) => (w.released ? 'released' : null),
};
export interface WorktreePlan { readonly id: string; readonly action: 'return-ritual'; readonly archiveFirst: boolean; readonly why: string }
/** The dispose plan of an abandoned worktree: the hand return ritual (kit/hand-release) — archive unpushed / dirty work first. */
export function planWorktree(w: WorktreeFacts, v: PinVerdict): WorktreePlan {
  const archiveFirst = w.dirty || w.unpushed > 0;
  return { id: v.id, action: 'return-ritual', archiveFirst, why: `idle ${Math.round(v.idleMin ?? 0)} min (${v.basis}) · ${archiveFirst ? `archive ${w.unpushed} unpushed${w.dirty ? ' ⊕ dirty' : ''} first` : 'nothing unpushed'}` };
}

/** A local branch or a special ref (train-manager/pr/<n> …). */
export interface RefFacts {
  readonly ref: string; readonly kind: 'branch' | 'ref';
  readonly openPrUpdatedMs: number | null;
  /** commits not in main (git rev-list --count <ref> --not main) */
  readonly ownCommits: number;
  readonly lastCommitMs: number | null;
  /** landed (in main) · the PR it names was closed */
  readonly landed: boolean; readonly prClosed: boolean;
}
export const refSpec: PinSpec<RefFacts> = {
  kind: (r) => r.kind,
  id: (r) => `${r.kind}:${r.ref}`,
  evidence: (r) => [{ source: 'open-pr', atMs: r.openPrUpdatedMs }, { source: 'commit', atMs: r.ownCommits > 0 ? r.lastCommitMs : null }],
  // An open PR protects its ref even when another reading says landed/closed · an unreadable count is never «0».
  ended: (r) => (r.openPrUpdatedMs !== null || !validCount(r.ownCommits) ? null : r.landed && r.ownCommits === 0 ? 'landed' : r.prClosed && r.ownCommits === 0 ? 'pr-closed-no-own-commits' : null),
};
const validCount = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;
export interface RefPlan { readonly id: string; readonly action: 'delete' | 'archive-ref' | 'keep'; readonly why: string }
/** The dispose plan of a ref. Delete only with 0 own commits AND landed or PR closed · own commits → archive ref first ·
 *  an open PR or an unreadable count → keep (never a guess that loses commits). */
export function planRef(r: RefFacts, v: PinVerdict): RefPlan {
  if (r.openPrUpdatedMs !== null) return { id: v.id, action: 'keep', why: 'open PR protects the ref' };
  if (!validCount(r.ownCommits)) return { id: v.id, action: 'keep', why: 'own commit count unreadable' };
  if (r.ownCommits > 0) return { id: v.id, action: 'archive-ref', why: `${r.ownCommits} own commits · idle ${Math.round(v.idleMin ?? 0)} min` };
  if (r.landed || r.prClosed) return { id: v.id, action: 'delete', why: r.landed ? 'landed · 0 own commits' : 'PR closed · 0 own commits' };
  return { id: v.id, action: 'keep', why: '0 own commits alone does not prove landed or PR closed' };
}
