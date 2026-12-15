// LAND-DECIDE-HOT-PATH (12-15 08:02 tick: decideMs 194,751 against decide_budget_sec 180 · the slowest-PR list said which PRs, never
// which step) — the decide phase's own clock: named phase segments (ledger · resume · list · order · loop …) ⊕ the inclusive wall time
// and call count of each reader the decide pass asks per PR (receipt · focused · reviewHold · prNow · …). Written to last-tick.json
// `decideSteps`, so the next regression names its step instead of a PR number.
// 세 얼굴: 관측 = last-tick.json decideSteps (phases · deps · top) · 판단 근거 = the step that holds the most ms · 수복과 인계 = the
//          step's reader is the one to read once per tick (this file never changes a decision — timing only, fail-open).
import type { LandDeps } from './land-graph.js';

export interface DecideStepStat { n: number; ms: number }
export interface DecideSteps {
  /** Named segments of the decide phase, in order of first mark (ms · wall). */
  phases: Record<string, number>;
  /** Per-reader inclusive wall ms ⊕ calls (a reader that calls another is counted in both). */
  deps: Record<string, DecideStepStat>;
  /** The slowest phase and the slowest reader — the one line a reader of last-tick.json needs. */
  top: string;
}

/** The per-PR readers of the decide pass (top-level LandDeps functions) — timed by `timedDecideDeps`. */
export const DECIDE_TIMED_DEPS = [
  'receipt', 'olderReceiptHead', 'focused', 'security', 'terra', 'baselineDiff', 'judHold', 'reviewHold', 'reviewHoldFp',
  'nameGuard', 'cellLink', 'cellSeats', 'prNow', 'staleRevert', 'headTimes', 'gateFixes', 'listPrs', 'refreshLatest', 'hotFiles',
] as const satisfies ReadonlyArray<keyof LandDeps>;
/** The incremental-decide readers (LandDeps.incremental) — timed as `incremental.<name>`. */
const INCREMENTAL_TIMED = ['mainSha', 'mainChangedFiles', 'mainChangedFilesMany', 'receiptFingerprint', 'holdFingerprint'] as const;

export interface DecideStepClock {
  /** Close the segment that started at the previous mark (or the clock's start) under `name` (repeat names add up). */
  mark(name: string): void;
  /** Add `ms` to a reader's stat (one call). */
  charge(name: string, ms: number): void;
  snapshot(): DecideSteps | null;
}

/** Step timings off (`LandDeps.decideStepClock: null`): marks and charges are dropped, no snapshot. */
export const NO_DECIDE_STEPS: DecideStepClock = { mark() {}, charge() {}, snapshot: () => null };

/** A running step clock always has a snapshot. */
export interface ActiveDecideStepClock extends DecideStepClock { snapshot(): DecideSteps }

export function createDecideStepClock(clock: () => number): ActiveDecideStepClock {
  const phases: Record<string, number> = {};
  const deps: Record<string, DecideStepStat> = {};
  let last = clock();
  return {
    mark(name) {
      const t = clock();
      phases[name] = (phases[name] ?? 0) + Math.max(0, t - last);
      last = t;
    },
    charge(name, ms) {
      const s = deps[name] ?? (deps[name] = { n: 0, ms: 0 });
      s.n++; s.ms += Math.max(0, ms);
    },
    snapshot() {
      const round = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
      const depsOut = Object.fromEntries(Object.entries(deps).sort((a, b) => b[1].ms - a[1].ms).map(([k, v]) => [k, { n: v.n, ms: Math.round(v.ms) }]));
      const p = Object.entries(phases).sort((a, b) => b[1] - a[1])[0];
      const r = Object.entries(depsOut)[0];
      const top = [p ? `phase ${p[0]} ${Math.round(p[1])} ms` : null, r ? `reader ${r[0]} ${r[1].ms} ms/${r[1].n}` : null].filter(Boolean).join(' · ');
      return { phases: round(phases), deps: depsOut, top };
    },
  };
}

/** The same deps with each named reader timed into `steps` (sync and async · `this` kept: live deps read `this.stateRoot`). A reader
 *  that is absent stays absent (the tick's `d.x?.()` checks keep their meaning). Timing never changes a value or a throw. */
export function timedDecideDeps(d: LandDeps, steps: DecideStepClock, clock: () => number): LandDeps {
  const out: LandDeps = { ...d };
  const wrap = <F extends (...a: never[]) => unknown>(name: string, f: F, self: () => unknown): F => (function (this: unknown, ...args: never[]) {
    const t0 = clock();
    let v: unknown;
    try { v = f.apply(this ?? self(), args); }
    catch (e) { steps.charge(name, clock() - t0); throw e; }
    if (v && typeof (v as Promise<unknown>).then === 'function') {
      return (v as Promise<unknown>).then(x => { steps.charge(name, clock() - t0); return x; }, (e: unknown) => { steps.charge(name, clock() - t0); throw e; });
    }
    steps.charge(name, clock() - t0);
    return v;
  }) as unknown as F;
  const o = out as unknown as Record<string, unknown>;
  for (const k of DECIDE_TIMED_DEPS) {
    const f = o[k];
    if (typeof f === 'function') o[k] = wrap(k, f as (...a: never[]) => unknown, () => out);
  }
  if (d.incremental) {
    const inc = { ...d.incremental } as unknown as Record<string, unknown>;
    for (const k of INCREMENTAL_TIMED) {
      const f = inc[k];
      if (typeof f === 'function') inc[k] = wrap(`incremental.${k}`, f as (...a: never[]) => unknown, () => d.incremental);
    }
    out.incremental = inc as unknown as NonNullable<LandDeps['incremental']>;
  }
  return out;
}
