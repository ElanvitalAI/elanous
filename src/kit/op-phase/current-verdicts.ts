// ORGAN-GOAL-BRIEF · sense guard — the lands/h and greens/h every phase reader decides on, read from their primary sources.
//
// S: the phase ledger's readers took the newest row of loops/throughput-controller.jsonl as «now».
// C: its only writer (the op-pulse graph) was retired 2026-12-18T21:43Z. On 12-22 `eln phase show` still printed «21:40Z lands 2/h»
//    (no date) while main took 90+ commits an hour, and the COS calibration planned capacity from the same dead row.
// Q: how does a reader get a number that is never older than the hour it claims to describe?
// A: a ledger row counts only while the newest one is inside the effect window. Past that, the rows are rebuilt from the sources: lands =
//    first-parent commits of main in each trailing hour · greens = the judge's own fresh tick (newest hour only — history is unknown).
//    A source that does not answer gives null («unknown»), never an old number.
//
// 세 얼굴: 관측 = `source` ⊕ `at` on every row (`eln phase show` prints both) / 판단 근거 = calibration.effect_window_min / 수복과 인계 = null.
import { judgeStageKpi } from '../bottleneck-doctor/judge-kpi.js';
import { HOUR_MS } from '../kpi/index.js';
import type { VerdictRow } from './calibrate.js';
import type { PhasePolicy } from './index.js';

const MIN = 60_000; // not-policy: one minute in ms (unit conversion)
/** The verdict word of a rebuilt row: a measurement, no diagnosis (policy.bottleneckOwner names no owner for it). */
export const MEASURED_VERDICT = 'measured';

export interface VerdictSources {
  readonly ledger: readonly VerdictRow[];
  /** commit times (ms) of main's first-parent line in [from, to) · null = git did not answer. */
  commits(from: number, to: number): readonly number[] | null;
  /** greens in the last hour from the judge's own tick · null = no fresh tick. */
  greens(now: number): number | null;
}

/** Rows newest last · `now` decides freshness. Pure over its sources. */
export function currentVerdicts(src: VerdictSources, policy: Pick<PhasePolicy, 'calibration'>, now: number): readonly VerdictRow[] {
  const fresh = policy.calibration.effectWindowMin * MIN;
  const newest = Date.parse(src.ledger.at(-1)?.at ?? '');
  if (Number.isFinite(newest) && now - newest <= fresh) return src.ledger;
  const hours = policy.calibration.measuredRows;
  const commits = src.commits(now - hours * HOUR_MS, now);
  const greens = src.greens(now);
  if (commits === null && greens === null) return [];
  return Array.from({ length: hours }, (_, i): VerdictRow => {
    const end = now - (hours - 1 - i) * HOUR_MS;
    return { at: new Date(end).toISOString(), verdict: MEASURED_VERDICT, source: 'git main first-parent · judge tick',
      lands: commits === null ? null : commits.filter(t => t >= end - HOUR_MS && t < end).length, greens: i === hours - 1 ? greens : null };
  });
}

export function liveCurrentVerdicts(stateRoot: string, now: number, policy: PhasePolicy, ledger: readonly VerdictRow[]): readonly VerdictRow[] {
  return currentVerdicts({
    ledger,
    commits: (from, to) => {
      const m = require('../../fed-state/main-landings.js') as typeof import('../../fed-state/main-landings.js');
      return m.mainCommits(new Date(from), new Date(to))?.map(c => Date.parse(c.ts)) ?? null;
    },
    greens: t => judgeStageKpi(stateRoot, t, policy.calibration.effectWindowMin).greens,
  }, policy, now);
}
