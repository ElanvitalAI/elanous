// RUN-DOCTOR-RULES-ACT-WHEN-LATE (12-22): once Run Doctor's planned repairs run again, a stale-build hand is restarted. Three things
// come first: a running turn, a person at the pane, and the release hours. A listing that cannot say whether a person is there is
// «unknown», and unknown never restarts. Pure: the caller supplies the facts and the policy minutes.
const KST_MIN = 9 * 60, DAY_MIN = 24 * 60, MIN_MS = 60_000; // not-policy: clock arithmetic
export interface RestartFacts {
  readonly nowMs: number;
  readonly working: boolean;
  /** Last time a person typed in or was attached to the pane · null = never · undefined = the listing does not say. */
  readonly personAtMs?: number | null;
}
export interface RestartLimits { readonly quietStartMin: number; readonly quietEndMin: number; readonly personQuietMin: number }
export type RestartHold = 'release-hours' | 'turn-running' | 'person-unknown' | 'person-recent';

export function restartHold(f: RestartFacts, p: RestartLimits): RestartHold | null {
  const kst = (Math.floor(f.nowMs / MIN_MS) + KST_MIN) % DAY_MIN;
  if (kst >= p.quietStartMin && kst < p.quietEndMin) return 'release-hours';
  if (f.working) return 'turn-running';
  if (f.personAtMs === undefined) return 'person-unknown';
  return f.personAtMs !== null && f.nowMs - f.personAtMs < p.personQuietMin * MIN_MS ? 'person-recent' : null;
}
