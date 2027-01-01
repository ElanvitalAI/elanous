// Body end (desk submission) to the first measured verdict, in minutes.
import { isInfraOutcome, type Job, type DispatchReport } from './index.js';
import { nextFlowSteps, type FlowPolicy, type FlowRow, type Held } from '../flow-step/index.js';

export interface RoomReason { readonly lane: string; readonly roomZero?: Readonly<Record<string, number>> }
/** A missing, skipped, or incomplete dispatch is unread, never an empty queue. */
export function verdictHolds(jobs: readonly Job[] | null, dispatch: Pick<DispatchReport, 'waiting' | 'skipped' | 'left'> | null, lanes: readonly RoomReason[] | null): Held[] | null {
  if (!jobs || !dispatch || dispatch.skipped || dispatch.left || !Array.isArray(dispatch.waiting) || !lanes) return null;
  const waiting = new Map(dispatch.waiting.map(w => [w.key, w]));
  const queued = jobs.filter(j => j.status === 'queued');
  const unknown = (why?: string): boolean => why === undefined || why === 'dispatch outcome unknown' || why === 'queue cause unknown';
  if (queued.some(j => unknown(waiting.get(j.key)?.why))) return null;
  return queued.map(j => {
    const w = waiting.get(j.key)!;
    const lane = w.lane ?? w.laneCap?.lane;
    const room = lanes.filter(l => lane && l.lane === lane).flatMap(l => Object.entries(l.roomZero ?? {}).filter(([, count]) => count > 0).map(([reason, count]) => `${l.lane}:${reason}=${count}`)).join(', ');
    // Only classify known capacity tokens; unrelated errors may also mention room-0.
    const parts = w.why.split(',').map(part => part.trim());
    const capacity = parts.includes('room-0') && parts.every(part => /^(?:room-0|avoided|busy|draining|cheap check running|hand check running|spot draining|no seat available|[^,\s]+ busy \(\d+ slots(?:; \d+\/\d+ used)?\)|[^,\s]+ seats unread)$/.test(part));
    const avoided = parts.some(part => /^[^,\s]+: avoided$/.test(part)) && parts.every(part => /^(?:[^,\s]+: avoided|[^,\s]+ seats unread)$/.test(part));
    return { id: j.key, code: w.code ?? (w.why === 'no room hosts' || capacity ? 'no lane room' : avoided ? 'avoided' : w.why), since: j.submittedAt, why: `${w.why}${room ? ` (${room})` : ''}`, ...(w.laneCap ? { laneCap: w.laneCap } : {}) };
  });
}
/** A-CHECK-THAT-WAITS-IS-NO-REPAIR: these causes say that every server is full. No code is broken, so the owner of the servers hears it and no repair opens
 *  (12-30: 24 of 92 failure records without a cause were such waits). */
export const NO_SERVER: readonly string[] = ['lane cap', 'no lane room', 'placement rejected candidates'];
/** One line for all of them. null = nothing to say, or it was said since the wait began. */
export function serverWait(row: FlowRow, steps: readonly { readonly code: string; readonly way: string; readonly oldestMin: number; readonly why: string }[], now: Date): { readonly line: string; readonly key: string } | null {
  const mine = steps.filter(s => NO_SERVER.includes(s.code));
  if (!mine.length || NO_SERVER.some(code => row.repairs?.[code])) return null;
  const min = Math.max(...mine.map(s => s.oldestMin)), since = new Date(+now - min * 60_000).toISOString().slice(0, 16), count = NO_SERVER.reduce((n, code) => n + (row.held?.[code] ?? 0), 0); // not-policy: minutes to milliseconds
  return { line: `${count} checks wait for a server since ${since}Z (${min} min): ${mine[0]!.why.slice(0, 200)}`, key: `checks-wait-for-a-server:${since}` }; // not-policy: length of one line
}
export function lookAtVerdicts(jobs: readonly Job[] | null, dispatch: Pick<DispatchReport, 'waiting' | 'skipped' | 'left'> | null, lanes: readonly RoomReason[] | null, last: FlowRow | null, policy: FlowPolicy & { windowMs: number }, now: Date) {
  const value = bodyEndToVerdict(jobs, now, policy.windowMs);
  return nextFlowSteps(verdictHolds(jobs, dispatch, lanes), value, last, policy,
    code => /^land hold on #\d+: its check waits in its place$/.test(code) ? null
      : /^(?:travels with a running check|claim check failed: job is a rider|queue changed during dispatch)$/.test(code) ? null   // it goes on with another check, or in the next turn
      : code === 'lane cap' || code === 'no lane room' ? ['gate-room-request', 'closed-hosts-recheck'] : [], now);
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
  // If no verdict was measured, waiting ages can signal a stalled desk with no running checks.
  if (!samples.length && !jobs.some(j => j.status === 'running')) {
    const waiting = jobs.filter(j => j.status === 'queued').map(j => (+now - Date.parse(j.submittedAt)) / 60_000).filter(n => Number.isFinite(n) && n >= 0);
    if (waiting.length) samples = waiting;
  }
  samples.sort((a, b) => a - b);
  if (!samples.length) return null;
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 ? samples[mid]! : (samples[mid - 1]! + samples[mid]!) / 2;
}
