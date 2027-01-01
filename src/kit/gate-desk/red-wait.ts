// A-SECOND-RED-WAITS-LONGER (DIRECTOR 12-31): in one day 1,044 of 1,775 scene runs repeated a scene that had only been red at the same head, and were red again: 19 of 47
// server hours. The same question is asked again after a wait that doubles from the second red on, up to one limit. A new head or a changed scene is another job and goes at once.
//
// 세 얼굴: 관측 = redWaits → `eln green status` and last-tick `redWaits` · 판단 근거 = the job's own count of measured reds · 수복과 인계 = a hand that asks by name goes at once;
// a red that says the head lacks the implementation is never tried again by time, and the cell says so once.
import { HEAD_LACKS_IT } from '../requirement-judge/sim-evidence-receipts.js';
import { isInfraOutcome, type Job, type JobKind, type JobKinds } from './index.js';

export interface RedWaitRule { /** no wait is longer */ readonly maxMin: number; /** who waits; everybody else asks by name and goes at once */ readonly by: readonly string[] }
export function redWaitRule(raw: unknown, at: string): RedWaitRule {
  const v = raw as { max_min?: unknown; by?: unknown } | null;
  if (!v || typeof v.max_min !== 'number' || !Number.isSafeInteger(v.max_min) || v.max_min < 1 || !Array.isArray(v.by) || !v.by.length || !v.by.every(b => typeof b === 'string' && !!b)) throw new Error(`job-kinds.yaml: ${at} needs max_min and by`);
  return { maxMin: v.max_min, by: v.by as string[] };
}
type Seen = Pick<Job, 'status' | 'result' | 'reds' | 'redSince' | 'endedAt' | 'updatedAt' | 'params'>;

/** A run that looked at the scene and saw it red. A server fault, a runner that gave no number and a run without a word are no reds. */
export const measuredRed = (job: Seen): boolean => job.status === 'done' && typeof job.result?.rc === 'number' && job.result.rc > 0 && !!job.result.outTail?.trim() && !isInfraOutcome(job);
export const headLacksIt = (job: Seen): boolean => measuredRed(job) && job.result!.outTail!.includes(HEAD_LACKS_IT);
/** Measured reds in a row, this one included. */
export const redsOf = (job: Seen): number => job.status === 'done' && job.result?.rc === 0 ? 0 : (job.reds ?? 0) + (measuredRed(job) ? 1 : 0);
/** What the next try of the job keeps of its reds. */
export const carriedReds = (job: Seen): Pick<Job, 'reds' | 'redSince'> => { const reds = redsOf(job); return reds ? { reds, redSince: job.redSince ?? job.endedAt ?? job.updatedAt } : {}; };
/** When the job may be tried again by time: null = the ordinary window of its kind decides · Infinity = only a new head. */
export function redWaitUntil(job: Seen, kind: Pick<JobKind, 'redWait' | 'retryAfterMin'>): number | null {
  if (!kind.redWait || !measuredRed(job)) return null;
  if (headLacksIt(job)) return Infinity;
  const reds = redsOf(job); if (reds < 2) return null;
  return Date.parse(job.endedAt ?? job.updatedAt) + Math.min(kind.redWait.maxMin, kind.retryAfterMin * 2 ** (reds - 1)) * 60_000; // not-policy: doubling and unit conversion
}

/** `until` null = it waits for a new head. */
export interface RedWait { readonly cell: string; readonly scene: string; readonly pr: string; readonly reds: number; readonly since: string; readonly until: string | null }
/** The scenes that wait now. One that nobody asked about for longer than the longest wait is no longer wanted (the cell has another head, or is closed). */
export function redWaits(jobs: readonly Job[], kinds: JobKinds, nowMs: number): RedWait[] {
  return jobs.flatMap(job => {
    const kind = kinds.kinds.get(job.kind), until = kind ? redWaitUntil(job, kind) : null;
    if (until === null || until <= nowMs || nowMs - Date.parse(job.askedAt ?? job.queuedAt) > kind!.redWait!.maxMin * 60_000) return []; // not-policy: unit conversion
    return [{ cell: job.params.cell ?? job.key, scene: `${job.params.world}/${job.params.scene}`, pr: job.params.pr ?? '', reds: redsOf(job), since: job.redSince ?? job.endedAt ?? job.updatedAt, until: until === Infinity ? null : new Date(until).toISOString() }];
  }).sort((a, b) => a.since.localeCompare(b.since) || a.cell.localeCompare(b.cell));
}
