import { expect, test } from 'bun:test';
import type { Job } from './index.js';
import { bodyEndToVerdict, lookAtVerdicts } from './verdict-wait.js';
import { withAct } from '../flow-step/index.js';

const now = new Date('2026-12-23T12:00:00Z');
const at = (min: number) => new Date(+now + min * 60_000).toISOString();
const job = (key: string, patch: Partial<Job> = {}): Job => ({ schema: 1, key, kind: 'pregate-light', by: 'test', params: {}, status: 'done', attempt: 1, submittedAt: at(-20), queuedAt: at(-20), updatedAt: at(-10), endedAt: at(-10), result: { rc: 0 }, ...patch });
const measure = (jobs: Job[] | null) => bodyEndToVerdict(jobs, now, 60 * 60_000);

test('median of first measured verdicts in the window', () => {
  expect(measure([job('a'), job('b', { submittedAt: at(-30), endedAt: at(-10), result: { rc: 1 } }), job('old', { submittedAt: at(-90), endedAt: at(-70) })])).toBe(15);
  expect(measure([job('a', { params: { head: 'x' }, endedAt: at(-15) }), job('b', { params: { head: 'x' } })])).toBe(5);
});
test('unread, infra, unknown and invalid are never zero', () => {
  expect(measure(null)).toBeNull();
  expect(measure([job('infra', { status: 'failed', result: { rc: 1, why: 'infra checkout' } }), job('unknown', { result: { rc: null } }), job('bad', { endedAt: 'bad' })])).toBeNull();
});
test('179 waits get a reason and take successive ways, unread dispatch takes none', () => {
  const jobs = Array.from({ length: 179 }, (_, i) => job(String(i), { status: 'queued', submittedAt: at(-20) }));
  const dispatch = { waiting: jobs.map(j => ({ key: j.key, kind: j.kind, why: 'no lane room' })) };
  const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
  const p = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
  const first = lookAtVerdicts(jobs, dispatch, lanes, null, p, now);
  expect(first.steps[0]).toMatchObject({ way: 'gate-room-request', count: 179, why: 'no lane room (pregate:overloaded=3)' });
  const emptyHosts = lookAtVerdicts(jobs, { waiting: jobs.map(j => ({ key: j.key, kind: j.kind, why: 'no room hosts' })) }, lanes, null, p, now);
  expect(emptyHosts.steps[0]).toMatchObject({ code: 'no lane room', way: 'gate-room-request', count: 179, why: 'no room hosts (pregate:overloaded=3)' });
  expect(lookAtVerdicts(jobs, null, lanes, first.row, p, now).steps).toEqual([]);
  const later = new Date(+now + 30 * 60_000);
  const judged = lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, first.steps[0]!), p, later);
  expect(judged.undo).toHaveLength(1);
  const second = lookAtVerdicts(jobs, dispatch, lanes, judged.row, p, later);
  expect(second.steps[0]?.way).toBe('closed-hosts-recheck');
  const judgedAgain = lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, second.steps[0]!), p, new Date(+later + 30 * 60_000));
  expect(lookAtVerdicts(jobs, dispatch, lanes, judgedAgain.row, p, new Date(+later + 30 * 60_000)).steps[0]?.way).toBe('repair');
});
test('when none runs, waiting age is the signal', () => {
  expect(measure([job('a', { status: 'queued', submittedAt: at(-20) }), job('b', { status: 'queued', submittedAt: at(-30) })])).toBe(25);
  expect(measure([job('a', { status: 'queued' }), job('b', { status: 'running' })])).toBeNull();
});
