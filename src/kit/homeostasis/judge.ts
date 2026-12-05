// kit/homeostasis/judge — the pure half of the homeostasis contract: duty lag → state, adaptive vital bands, the inner self-heal
// pick, the backlog fold plan, the outer recovery ladder. No I/O here (inner.ts · outer.ts · emergency.ts are the ports).
//
// 세 얼굴: 관측 = the rows these functions return (they land in the homeostasis heartbeat and the case rows) / 판단 근거 = the spec
//          (graphs/policies/homeostasis.yaml ⊕ agent.yaml homeostasis:) / 수복과 인계 = the ladder actions the callers run.
import type { BandSpec, DutySpec, HealAction, HomeostasisSpec } from './spec.js';

const MIN = 60_000;

/** What reading a fact gave: a time, or why there is none (E2: missing · unparsable · skew are «unmeasured», never «late»). */
/** `due` = atMs is a passed DEADLINE (a prescription queue), not the time of the last success: the duty is late at once — no
 *  max_lag_min on top (review #42826 must-fix 4). */
export interface FactRead { readonly atMs: number | null; readonly why: 'ok' | 'missing' | 'unparsable' | 'skew'; readonly due?: boolean }
export type DutyState = 'ok' | 'slow' | 'late' | 'unmeasured';
export interface DutyRow { readonly id: string; readonly state: DutyState; readonly lagMin: number | null; readonly maxLagMin: number; readonly why: string }

/** One duty's state from its fact (and its progress fact · E10). */
export function judgeDuty(d: Pick<DutySpec, 'id' | 'maxLagMin' | 'progressWindowMin'>, fact: FactRead, progress: FactRead | null, nowMs: number): DutyRow {
  if (fact.atMs === null) return { id: d.id, state: 'unmeasured', lagMin: null, maxLagMin: d.maxLagMin, why: `fact ${fact.why}` };
  const lagMin = Math.max(0, (nowMs - fact.atMs) / MIN);
  const r1 = Math.round(lagMin * 10) / 10;
  if (fact.due && fact.atMs <= nowMs) return { id: d.id, state: 'late', lagMin: r1, maxLagMin: d.maxLagMin, why: `deadline passed ${r1}m ago` };
  if (lagMin <= d.maxLagMin) return { id: d.id, state: 'ok', lagMin: r1, maxLagMin: d.maxLagMin, why: 'in SLA' };
  if (progress && progress.atMs !== null && (nowMs - progress.atMs) / MIN <= d.progressWindowMin)
    return { id: d.id, state: 'slow', lagMin: r1, maxLagMin: d.maxLagMin, why: `past SLA but progressing (progress ${Math.round((nowMs - progress.atMs) / MIN)}m ago)` };
  return { id: d.id, state: 'late', lagMin: r1, maxLagMin: d.maxLagMin, why: `lag ${r1}m > ${d.maxLagMin}m` };
}

// ── vitals ⊕ adaptive bands ──────────────────────────────────────────────────────────────────────────────────────────────
export interface VitalRow { readonly id: string; readonly value: number | null; readonly high: number; readonly adaptive: boolean; readonly state: 'ok' | 'high' | 'unmeasured' }

/** The band's upper edge: max(base, mean + k·sd of the healthy history) once min_samples exist — else the base (set-point). */
export function bandHigh(b: BandSpec, history: readonly number[]): { high: number; adaptive: boolean } {
  if (b.k <= 0 || history.length < Math.max(2, b.minSamples)) return { high: b.base, adaptive: false };
  const mean = history.reduce((a, x) => a + x, 0) / history.length;
  const sd = Math.sqrt(history.reduce((a, x) => a + (x - mean) ** 2, 0) / history.length);
  return { high: Math.max(b.base, Math.round((mean + b.k * sd) * 100) / 100), adaptive: true };
}

export function judgeVitals(values: Readonly<Record<string, number | null>>, bands: Readonly<Record<string, BandSpec>>, history: Readonly<Record<string, readonly number[]>>): VitalRow[] {
  return Object.entries(bands).map(([id, b]) => {
    const { high, adaptive } = bandHigh(b, history[id] ?? []);
    const v = values[id];
    if (v === null || v === undefined || !Number.isFinite(v)) return { id, value: null, high, adaptive, state: 'unmeasured' as const };
    return { id, value: Math.round(v * 100) / 100, high, adaptive, state: v > high ? 'high' as const : 'ok' as const };
  });
}

/** Only in-band samples enter the history — the band follows the agent's normal, never its sickness (no ratchet). */
export function nextHistory(history: Readonly<Record<string, readonly number[]>>, rows: readonly VitalRow[], keep: number): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const r of rows) {
    const h = [...(history[r.id] ?? [])];
    if (r.state === 'ok' && r.value !== null) h.push(r.value);
    out[r.id] = h.slice(-keep);
  }
  return out;
}

/** The duty_lag_ratio vital: max lag / max_lag over the measured duties (null = none measured). */
export function dutyLagRatio(rows: readonly DutyRow[]): number | null {
  const r = rows.filter(d => d.lagMin !== null && d.state !== 'slow').map(d => d.lagMin! / d.maxLagMin);
  return r.length ? Math.round(Math.max(...r) * 100) / 100 : null;
}

// ── inner self-heal pick ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface HealState { readonly last: Readonly<Record<string, number>>; readonly reticks: number; readonly restarts: number }
export const emptyHealState = (): HealState => ({ last: {}, reticks: 0, restarts: 0 });

/** The first ladder step whose vitals are out of band, whose cooldown passed, and (request-restart) whose preconditions hold.
 *  E4: restarts ≥ max_restarts → request-restart is never picked again this episode (the outer ladder climbs to the deputy). */
export function pickHeal(spec: Pick<HomeostasisSpec, 'selfHeal' | 'maxRestarts'>, vitals: readonly VitalRow[], st: HealState, nowMs: number): HealAction | null {
  const high = new Set(vitals.filter(v => v.state === 'high').map(v => v.id));
  // request-restart, once ready (after_failed re-ticks spent · restarts left · cooldown passed), goes before the re-tick it follows —
  // otherwise an always-eligible re-tick would hide it forever
  const ready = (s: (typeof spec.selfHeal)[number]): boolean => s.when.some(w => high.has(w)) && !(st.last[s.action] !== undefined && nowMs - st.last[s.action]! < s.cooldownMin * MIN);
  const restart = spec.selfHeal.find(s => s.action === 'request-restart');
  if (restart && ready(restart) && st.reticks >= restart.afterFailed && st.restarts < spec.maxRestarts) return 'request-restart';
  for (const s of spec.selfHeal) {
    if (!s.when.some(w => high.has(w))) continue;
    const last = st.last[s.action];
    if (last !== undefined && nowMs - last < s.cooldownMin * MIN) continue;
    if (s.action === 'request-restart' && (st.reticks < s.afterFailed || st.restarts >= spec.maxRestarts)) continue;
    return s.action;
  }
  return null;
}

/** The heal state after a sample: an action stamps its time and counts; an all-in-band sample ends the episode (counters reset). */
export function nextHealState(st: HealState, acted: HealAction | null, vitals: readonly VitalRow[], nowMs: number): HealState {
  if (!vitals.some(v => v.state === 'high')) return { last: st.last, reticks: 0, restarts: 0 };
  if (!acted) return st;
  return { last: { ...st.last, [acted]: nowMs }, reticks: st.reticks + (acted === 're-tick' ? 1 : 0), restarts: st.restarts + (acted === 'request-restart' ? 1 : 0) };
}

// ── backlog fold plan ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface FoldCandidate { readonly id: number; readonly protected: boolean }
/** Rows newest first. Above cap: keep the newest keep_newest and every protected row (crown · P0) · fold the rest (≤ max_per_run). */
export function foldPlan(rows: readonly FoldCandidate[], fold: Pick<HomeostasisSpec['fold'], 'cap' | 'keepNewest' | 'maxPerRun'>): { fold: number[]; protectedKept: number; kept: number } {
  const protectedKept = rows.filter(r => r.protected).length;
  if (rows.length <= fold.cap) return { fold: [], protectedKept, kept: rows.length };
  const open = rows.filter(r => !r.protected);
  const out = open.slice(fold.keepNewest).slice(0, fold.maxPerRun).map(r => r.id);
  return { fold: out, protectedKept, kept: rows.length - out.length };
}

// ── outer recovery ladder (per agent · duty) ─────────────────────────────────────────────────────────────────────────────
export type Rung = 'ok' | 'self-heal' | 'deputy' | 'human' | 'unmeasured';
export type LadderAction = 'self-heal' | 'deputy-takeover' | 'deputy-run' | 'restart' | 'handback' | 'human-card' | 'unmeasured-card' | 'resolve' | 'slow-note';
export interface LadderState {
  readonly rung: Rung; readonly since: string; readonly deputySince: string | null; readonly humanAt: string | null;
  readonly healthy: number; readonly lastHandbackAt: string | null; readonly cardAt: string | null; readonly episode: number;
  /** The deputy's lease token (the granting version) while it holds the duty — renew/handback present it (outer.ts · lease.ts). */
  readonly leaseGen?: number | null;
  /** Step 3 (대표 11:41 «alert → 인지 → 조치»): when the sanctioned restart door ran this episode · the human card comes only after it
   *  had its own self-heal budget to work — the ladder is exhausted only then. */
  readonly restartAt?: string | null;
}
export const initialLadder = (now: Date): LadderState => ({ rung: 'ok', since: now.toISOString(), deputySince: null, humanAt: null, healthy: 0, lastHandbackAt: null, cardAt: null, episode: 0 });
export interface LadderInput {
  readonly duty: DutyRow;
  /** The agent's own recovery signal (its recovers_by duty in SLA ⊕ its homeostasis heartbeat fresh). */
  readonly recovered: boolean;
  /** A deputy is declared and this duty has a playbook. */
  readonly canDeputy: boolean;
  /** E4: the inner watchdog spent its restarts this episode (restart → same failure). */
  readonly restartsExhausted: boolean;
}

const since = (iso: string | null, nowMs: number): number => (iso ? (nowMs - Date.parse(iso)) / MIN : Number.POSITIVE_INFINITY);

export function ladderStep(prev: LadderState | null, i: LadderInput, L: HomeostasisSpec['ladder'], now: Date): { next: LadderState; actions: LadderAction[] } {
  const p = prev ?? initialLadder(now); const nowMs = now.getTime(); const at = now.toISOString();
  const late = i.duty.state === 'late';
  // the deputy rung is left only through the hysteresis handback — whatever the covered duty's own fact says meanwhile
  if (p.rung === 'deputy') {
    const healthy = i.recovered ? p.healthy + 1 : 0;
    if (healthy >= L.handbackHealthySamples && since(p.lastHandbackAt, nowMs) >= L.handbackMinIntervalMin)
      return { next: { ...p, rung: 'ok', since: at, deputySince: null, humanAt: null, healthy: 0, lastHandbackAt: at, cardAt: null, restartAt: null }, actions: ['handback', 'resolve'] };
    const actions: LadderAction[] = ['deputy-run'];
    let humanAt = p.humanAt; let restartAt = p.restartAt ?? null;
    // the deputy covered its budget and the agent is still not back → step 3: the sanctioned restart · only after THAT had its own
    // self-heal budget is the ladder exhausted (one decision card per repeat window)
    if (since(p.deputySince, nowMs) >= L.deputyBudgetMin) {
      if (!restartAt) { actions.push('restart'); restartAt = at; }
      else if (since(restartAt, nowMs) >= L.selfHealBudgetMin && since(p.humanAt, nowMs) >= L.humanRepeatMin) { actions.push('human-card'); humanAt = at; }
    }
    return { next: { ...p, healthy, humanAt, restartAt }, actions };
  }
  if (i.duty.state === 'unmeasured') {
    // E2: an unreadable / skewed fact is never «late» — one card per repeat window, no deputy
    if (p.rung === 'unmeasured' && since(p.cardAt, nowMs) < L.humanRepeatMin) return { next: p, actions: [] };
    return { next: { ...p, rung: 'unmeasured', since: p.rung === 'unmeasured' ? p.since : at, cardAt: at }, actions: ['unmeasured-card'] };
  }
  if (!late) {
    if (p.rung === 'ok') return { next: p, actions: i.duty.state === 'slow' ? ['slow-note'] : [] };
    if (i.duty.state === 'slow' && p.rung === 'self-heal') return { next: p, actions: ['slow-note'] }; // E10: progressing → no climb
    return { next: { ...p, rung: 'ok', since: at, healthy: 0, humanAt: null, cardAt: null, restartAt: null }, actions: ['resolve'] };
  }
  // late
  if (p.rung === 'ok' || p.rung === 'unmeasured') {
    const episode = p.episode + 1;
    if (i.restartsExhausted && i.canDeputy) return { next: { ...p, rung: 'deputy', since: at, deputySince: at, healthy: 0, episode }, actions: ['deputy-takeover'] };
    return { next: { ...p, rung: 'self-heal', since: at, healthy: 0, humanAt: null, episode, restartAt: null }, actions: ['self-heal'] };
  }
  if (p.rung === 'self-heal') {
    if (since(p.since, nowMs) >= L.selfHealBudgetMin || i.restartsExhausted) {
      if (i.canDeputy) return { next: { ...p, rung: 'deputy', since: at, deputySince: at, healthy: 0 }, actions: ['deputy-takeover'] };
      // no deputy: step 3 the restart door first · the human only after the restart had its budget
      if (!p.restartAt) return { next: { ...p, restartAt: at }, actions: ['restart'] };
      if (since(p.restartAt, nowMs) < L.selfHealBudgetMin) return { next: p, actions: ['self-heal'] };
      return { next: { ...p, rung: 'human', since: at, humanAt: at }, actions: ['human-card'] };
    }
    return { next: p, actions: ['self-heal'] };
  }
  // human
  if (since(p.humanAt, nowMs) >= L.humanRepeatMin) return { next: { ...p, humanAt: at }, actions: ['human-card'] };
  return { next: p, actions: [] };
}
