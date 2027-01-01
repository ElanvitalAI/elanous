import { expect, test } from 'bun:test';
import { loadCausePolicy } from '../fleet-conductor/failure-causes.js';
import type { GoalOutcome } from '../fleet-conductor/execution-yield.js';
import { measureFirstTries, type CompletedFirstTry } from './index.js';

const policy = loadCausePolicy();
const now = new Date('2026-12-28T12:00:00Z');
const windowMs = 3 * 60 * 60 * 1000;
const SINGLE_ATTEMPT = 1;
const row = (goal: string, reason: string, cls: GoalOutcome['class'] = 'agent-fail', finishedAt = '2026-12-28T12:00:00Z', attempts = SINGLE_ATTEMPT): CompletedFirstTry => ({ attempts, finishedAt, outcome: { goal, reason, class: cls, wallMin: null, peakRssMb: null, body: 'subagent' } });

test('measures first tries on the inclusive three-hour boundary and groups policy ways', () => {
  const rows = [row('PR', '', 'pr'), row('S', 'needs decomposition'), row('C', 'goal-elaboration-protected-path'), row('D', 'already green'), row('P', 'split child PR head unconfirmed'), row('H', 'needs-decision'), row('EDGE', '', 'pr', '2026-12-28T09:00:00Z', 0), row('OLD', '', 'pr', '2026-12-28T08:59:59Z'), row('RETRY', '', 'pr', '2026-12-28T12:00:00Z', 2)];
  expect(measureFirstTries(rows, now, windowMs, policy)).toEqual({ first_try_pr_share: 2 / 7, causes: { split: ['S'], criteria: ['C'], done: ['D'], prerequisite: ['P'] } });
});

test('excludes human decision and permission blockers even with an actionable reason', () => {
  const reading = measureFirstTries([
    row('SAFE', 'needs decomposition'),
    row('ACCESS', 'needs decomposition; permission denied'),
    row('DECISION', 'already green; needs-decision'),
    row('ACCESS2', 'goal-elaboration-protected-path; EACCES'),
  ], now, windowMs, policy);
  expect(reading).toEqual({ first_try_pr_share: 0, causes: { split: ['SAFE'], criteria: [], done: [], prerequisite: [] } });
});

test('counts a first-attempt commit as a non-PR outcome', () => {
  expect(measureFirstTries([row('COMMIT', '', 'commit'), row('PR', '', 'pr')], now, windowMs, policy)).toEqual({
    first_try_pr_share: 0.5,
    causes: { split: [], criteria: [], done: [], prerequisite: [] },
  });
});

test('distinguishes zero from empty, invalid and unknown measurements', () => {
  expect(measureFirstTries([row('X', 'needs decomposition')], now, windowMs, policy).first_try_pr_share).toBe(0);
  for (const input of [null, [], [row('X', '', 'pr', 'unknown')], [row('X', '', 'continue')], [row('X', '', 'unknown' as GoalOutcome['class'])]]) {
    expect(measureFirstTries(input, now, windowMs, policy).first_try_pr_share).toBeNull();
  }
  expect(measureFirstTries([row('X', '', 'pr')], now, 0, policy).first_try_pr_share).toBeNull();
});
