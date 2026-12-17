// REPAIR-PLACEMENT-NEEDS-PR-READ — a batch that repairs open PRs goes only to hosts that can read and push them (the guardian's
// `preemptible` fact = no GitHub access by design). The measured-room path is proven end to end in
// src/ux-sim/sim-world/land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.ts; this pins the goal rule and the census-path filter.
import { expect, test } from 'bun:test';
import type { ResourceFacts } from '../kit/resource-facts/index.js';
import { avoidRoom, batchAvoidHosts, batchNeedsPrAccess, batchPreferHost, prAccessHosts } from './fleet-batch-remote.js';
import { batchGoalTimeout } from './fleet-batch-capacity.js';
import { POLICY } from './fixtures/fleet-batch-policy.js';

test('a goal naming the PR it repairs needs PR access · a plain goal does not', () => {
  expect(batchNeedsPrAccess([{ goal: 'x' } as { pr?: number }, { pr: 46081 }])).toBe(true);
  expect(batchNeedsPrAccess([{}, { pr: 0 }, { pr: 1.5 }])).toBe(false);
});

test('the census path drops preemptible hosts (short names, any case) and keeps the rest in order', () => {
  const facts = { hosts: [{ host: 'spot-a.tail', preemptible: true }, { host: 'hand-b', preemptible: false }, { host: 'hand-c' }] } as unknown as ResourceFacts;
  expect(prAccessHosts(['hand-c', 'SPOT-A', 'hand-b', 'spot-a.tail'], facts)).toEqual(['hand-c', 'hand-b']);
  // fail-closed: a host the facts do not know is never assumed to have GitHub access
  expect(prAccessHosts(['hand-new', 'hand-b'], facts)).toEqual(['hand-b']);
});

test('C2: a stranded retry batch prefers the one host every goal names · mixed or absent → none', () => {
  expect(batchPreferHost([{ preferHost: 'hand-a' }, { preferHost: 'hand-a' }])).toBe('hand-a');
  expect(batchPreferHost([{ preferHost: 'hand-a' }, { preferHost: 'hand-b' }])).toBeUndefined();
  expect(batchPreferHost([{ preferHost: 'hand-a' }, {}])).toBeUndefined();
  expect(batchPreferHost([])).toBeUndefined();
});

// TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ③: a relaunch after a lost worker lease avoids that host while another has room
test('③ avoid is soft: the lost host leaves the room while another host has some · alone it stays (named)', () => {
  expect(batchAvoidHosts([{ avoidHosts: ['hand-a'] }, { avoidHosts: ['hand-a', 'hand-b'] }, {}])).toEqual(['hand-a', 'hand-b']);
  const room = { slots: { 'hand-a.tail': 3, 'hand-c': 1 }, skipped: [] as string[] };
  expect(avoidRoom(room, ['HAND-A'])).toEqual({ slots: { 'hand-c': 1 }, skipped: ['hand-a.tail: avoided (its worker lease was lost under an earlier launch)'] });
  expect(avoidRoom({ slots: { 'hand-a': 2 }, skipped: [] }, ['hand-a'])).toEqual({ slots: { 'hand-a': 2 }, skipped: ['avoided hand-a: no other host has room — kept'] });
  expect(avoidRoom(room, [])).toBe(room);
});

// ②: a batch whose every goal names its own wallclock runs under the largest of them
test('② goal wallclock: every goal names one → the largest · any goal without → the policy cap · reserve must fit', () => {
  // expectations derived from the inputs and the POLICY fixture (NUMGUARD: no bound literal of its own)
  const own = [{ timeoutMin: POLICY.goalTimeoutMin - 20 }, { timeoutMin: POLICY.goalTimeoutMin + 30 }];
  expect(batchGoalTimeout(POLICY, own).goalTimeoutMin).toBe(Math.max(...own.map((g) => g.timeoutMin)));
  expect(batchGoalTimeout(POLICY, [own[0]!, {}]).goalTimeoutMin).toBe(POLICY.goalTimeoutMin);
  expect(batchGoalTimeout(POLICY, []).goalTimeoutMin).toBe(POLICY.goalTimeoutMin);
  // a finalize reserve as long as the goal's own wallclock does not fit inside it → the policy cap stays
  expect(batchGoalTimeout({ ...POLICY, wallclockFinalizeReserveMs: own[0]!.timeoutMin * 60_000 }, [own[0]!]).goalTimeoutMin).toBe(POLICY.goalTimeoutMin);
});
