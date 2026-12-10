/**
 * LOOP-ADAPTIVE-CADENCE — 짧은 트리거 회전 줄이기.
 *
 * S: short-cadence triggers keep rotating every base interval even when each fire has effect 0 —
 *    the memo backoff (trigger-memo.ts) keys on repeated failure fingerprints, not on a zero outcome,
 *    so a loop that «succeeds» while producing nothing never slows down.
 * C: a short trigger that fires with zero effect should not keep the base rotation: its interval doubles
 *    (capped) until an effect, an explicit wake, or an exemption restores the base cadence. A KPI-violating
 *    owner must NOT be throttled — their loop keeps the base cadence so the violation is still worked.
 *    A trigger with effect 0 for 24 h is a retire candidate: ONE card, never a silent drop.
 * Q: what is the effective interval of this trigger right now, and should this window fire?
 * A: this module — a pure judge over the fire history (at · effect · explicit wake). 세 얼굴:
 *    관측 = the effective interval + zero-effect age surfaced by the caller · 판정 근거 = the doubling
 *    streak and the KPI-owner hold · 수복과 인계 = the retire-candidate card names the trigger and the
 *    fix (an effect · an explicit wake · an exemption restores the base cadence at once).
 */
import type { Database } from 'bun:sqlite';

export interface AdaptiveCadencePolicy {
  /** Base rotation (min) — the trigger's declared cadence. */
  baseIntervalMin: number;
  /** Upper bound of the doubling (min). The effective interval never exceeds this. */
  capIntervalMin: number;
  /** Effect-0 streak (min) after which exactly ONE retire-candidate card is sent. 24 h = 1440. */
  retireCardAfterMin: number;
}

export const ADAPTIVE_CADENCE_DEFAULTS: AdaptiveCadencePolicy = {
  baseIntervalMin: 5,
  capIntervalMin: 160,
  retireCardAfterMin: 24 * 60,
};

/** One past fire of a trigger: when it started and whether it had any effect. */
export interface CadenceFireRow {
  at: number;
  /** True when the fire produced its outcome (probe effect > 0); false = effect 0. */
  effect: boolean;
  /** An explicit wake (wake.signal present / manual fire / retry) fired this window immediately. */
  explicitWake?: boolean;
}

export interface CadenceInput {
  policy: AdaptiveCadencePolicy;
  /** The KPI the trigger's owner is currently violating (absent = not violating — base cadence applies). */
  kpiViolationOwner?: boolean;
  /** An exemption (memo-style glob match, quiet-window exempt, …) — always base cadence, always immediate. */
  exempt?: boolean;
  /** Past fires, oldest first. Only the tail after the last effect / explicit wake matters. */
  fires: readonly CadenceFireRow[];
}

/** The trailing run of effect-0, non-explicit fires — the doubling streak. */
export function zeroEffectStreak(fires: readonly CadenceFireRow[]): CadenceFireRow[] {
  const streak: CadenceFireRow[] = [];
  for (let i = fires.length - 1; i >= 0; i--) {
    const f = fires[i]!;
    if (f.effect || f.explicitWake) break;
    streak.push(f);
  }
  return streak.reverse();
}

/**
 * The effective interval (min): KPI-violating owners and exempt triggers keep the base cadence (their
 * loop must keep rotating — throttling it would hide the violation / the exemption's promise). Everyone
 * else doubles the base for each trailing effect-0 fire, capped: base · 2·base · 4·base … cap.
 */
export function effectiveIntervalMin(input: CadenceInput): number {
  if (input.kpiViolationOwner || input.exempt) return input.policy.baseIntervalMin;
  const streak = zeroEffectStreak(input.fires).length;
  if (streak === 0) return input.policy.baseIntervalMin;
  return Math.min(input.policy.capIntervalMin, input.policy.baseIntervalMin * 2 ** streak);
}

/**
 * Should this window fire? An explicit wake or an exemption fires at once (immediate), whatever the
 * interval says. Otherwise the fire is due only when `sinceLastMin` reached the effective interval.
 */
export function shouldFire(input: CadenceInput & { sinceLastMin: number; explicitWake?: boolean }): boolean {
  if (input.exempt || input.explicitWake) return true;
  return input.sinceLastMin >= effectiveIntervalMin(input);
}

/**
 * The age (min) of the trailing zero-effect episode — from the first effect-0 fire after the last
 * effect/wake to `now`. null when there is no episode (an effect or a wake is fresh).
 */
export function zeroEffectAgeMin(input: CadenceInput & { now: number }): number | null {
  const streak = zeroEffectStreak(input.fires);
  if (!streak.length) return null;
  return Math.max(0, (input.now - streak[0]!.at) / 60_000);
}

/**
 * A 24 h zero-effect trigger is a retire candidate — ONE card per episode (a new episode starts after
 * an effect or an explicit wake resets the streak). The card never drops the trigger: the rotation
 * simply keeps the capped interval until then.
 */
export function retireCandidateDue(input: CadenceInput & { now: number }): boolean {
  const age = zeroEffectAgeMin(input);
  return age !== null && age >= input.policy.retireCardAfterMin;
}

/** One retire-candidate card per episode: the episode key is the first effect-0 fire's timestamp. */
export function retireCandidateKey(input: CadenceInput): string | null {
  const streak = zeroEffectStreak(input.fires);
  return streak.length ? `adaptive-cadence-retire:${streak[0]!.at}` : null;
}

/**
 * Read the fire history of one trigger from the trigger registry (graph_trigger_launches), oldest
 * first, mapping each row to { at, effect, explicitWake } — `effect` comes from the caller's outcome
 * probe (`outcomeOk`), explicit wakes from the fire reason (wake.signal / manual / retry).
 */
export function readCadenceFires(
  db: Database,
  graphId: string,
  outcomeOk: (startedAt: string) => boolean,
): CadenceFireRow[] {
  const rows = db.query<{ started_at: string; reason: string | null; cause: string | null; attempt: number }, [string]>(
    `SELECT started_at, reason, cause, attempt FROM graph_trigger_fires WHERE graph_id = ? ORDER BY window ASC`,
  ).all(graphId);
  return rows.map(r => ({
    at: Date.parse(r.started_at),
    effect: outcomeOk(r.started_at),
    explicitWake: (r.reason?.includes('/wake.signal') || r.cause === 'manual' || r.attempt > 1) ?? false,
  }));
}
