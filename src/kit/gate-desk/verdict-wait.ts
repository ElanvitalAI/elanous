// Body end (desk submission) to the first measured verdict, in minutes.
import { isInfraOutcome, type Job, type DispatchReport } from './index.js';
import { nextFlowSteps, type FlowPolicy, type FlowRow, type Held } from '../flow-step/index.js';

export interface RoomReason { readonly lane: string; readonly roomZero?: Readonly<Record<string, number>> }
/** A missing, skipped, or incomplete dispatch is unread, never an empty queue. */
export function verdictHolds(jobs: readonly Job[] | null, dispatch: Pick<DispatchReport, 'waiting' | 'skipped' | 'left'> | null, lanes: readonly RoomReason[] | null): Held[] | null {
  if (!jobs || !dispatch || dispatch.skipped || dispatch.left || !Array.isArray(dispatch.waiting) || !lanes) return null;
  const waiting = new Map(dispatch.waiting.map(w => [w.key, w]));
  const queued = jobs.filter(j => j.status === 'queued');
  if (queued.some(j => !waiting.has(j.key))) return null;
  return queued.map(j => {
    const w = waiting.get(j.key)!;
    const room = lanes.flatMap(l => Object.entries(l.roomZero ?? {}).filter(([, count]) => count > 0).map(([reason, count]) => `${l.lane}:${reason}=${count}`)).join(', ');
    // An empty host set is the dispatcher's concrete form of no lane room; keep its original reason for the operator.
    return { id: j.key, code: w.why === 'no room hosts' ? 'no lane room' : w.why, since: j.submittedAt, why: `${w.why}${room ? ` (${room})` : ''}` };
  });
}
export function lookAtVerdicts(jobs: readonly Job[] | null, dispatch: Pick<DispatchReport, 'waiting' | 'skipped' | 'left'> | null, lanes: readonly RoomReason[] | null, last: FlowRow | null, policy: FlowPolicy & { windowMs: number }, now: Date) {
  const value = bodyEndToVerdict(jobs, now, policy.windowMs);
  return nextFlowSteps(verdictHolds(jobs, dispatch, lanes), value, last, policy,
    code => code === 'lane cap' || code === 'no lane room' ? ['gate-room-request', 'closed-hosts-recheck'] : [], now);
}

/** null jobs means the desk could not be read; an empty or invalid sample is not zero. */
export function bodyEndToVerdict(jobs: readonly Job[] | null, now: Date, windowMs: number): number | null {
  if (!jobs || !Number.isFinite(+now) || !(windowMs > 0)) return null;
  const first = new Map<string, { end: number; minutes: number }>();
  for (const j of jobs) {
    if ((j.status !== 'done' && j.status !== 'failed') || isInfraOutcome(j) || j.result?.rc == null) continue;
    const start = Date.parse(j.submittedAt), end = Date.parse(j.endedAt ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end > +now) continue;
    const head = j.params.head ? `${j.params.pr ?? ''}:${j.params.head}` : j.key;
    const old = first.get(head);
    if (!old || end < old.end) first.set(head, { end, minutes: (end - start) / 60_000 });
  }
  let samples = [...first.values()].filter(x => x.end >= +now - windowMs).map(x => x.minutes);
  // With no running check, the age of the waiting checks is the only honest signal of the stalled desk.
  if (!jobs.some(j => j.status === 'running')) {
    const waiting = jobs.filter(j => j.status === 'queued').map(j => (+now - Date.parse(j.submittedAt)) / 60_000).filter(n => Number.isFinite(n) && n >= 0);
    if (waiting.length) samples = waiting;
  }
  samples.sort((a, b) => a - b);
  if (!samples.length) return null;
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 ? samples[mid]! : (samples[mid - 1]! + samples[mid]!) / 2;
}
