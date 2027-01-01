// Building blocks for screen-job notices. This is not yet connected to the job
// lifecycle: the door's policy needs screen-job kinds before these can be sent.
import { createHash } from 'node:crypto';
import type { Happened } from '../../notices/notice-door.js';

export type JobSide = 'windows' | 'mac';
export type JobNeed = 'password' | 'person';
export type JobNotice =
  | { readonly state: 'waiting'; readonly side: JobSide; readonly need: JobNeed; readonly deadline: number }
  | { readonly state: 'done' | 'failed' };

/** A job has one stable, opaque tag, regardless of the computer or state.
 * The identifier itself must not be exposed on a locked screen or in a URL.
 */
export function jobNoticeKey(job: string): string {
  if (!job) throw new Error('A screen job needs an identifier');
  return `screen-job:${createHash('sha256').update(job).digest('hex')}`;
}

/** Construct from a closed vocabulary, never from instructions or screen text.
 * These kinds are not yet in notices.yaml; do not send until policy is added.
 */
export function makeJobNotice(job: string, event: JobNotice): Happened {
  const key = jobNoticeKey(job);
  if (event.state === 'waiting') {
    if (!Number.isFinite(event.deadline)) throw new Error('A wait needs a deadline');
    if (event.side !== 'windows' && event.side !== 'mac') throw new Error('Unknown computer');
    if (event.need !== 'password' && event.need !== 'person') throw new Error('Unknown need');
    return { key, kind: `screen_job_${event.side}_${event.need}`, place: key, url: '/app/home/',
      name: `${event.side === 'windows' ? 'Windows' : 'Mac'}: ${event.need === 'password' ? 'password needed' : 'person needed'}`,
      deadline: event.deadline };
  }
  if (event.state !== 'done' && event.state !== 'failed') throw new Error('Unknown screen job state');
  return { key, kind: `screen_job_${event.state}`, place: key, url: '/app/home/',
    name: event.state === 'done' ? 'Screen job finished' : 'Screen job could not finish' };
}
