// REPAIR-PLACEMENT-NEEDS-PR-READ — a batch that repairs open PRs goes only to hosts that can read and push them (the guardian's
// `preemptible` fact = no GitHub access by design). The measured-room path is proven end to end in
// src/ux-sim/sim-world/land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.ts; this pins the goal rule and the census-path filter.
import { expect, test } from 'bun:test';
import type { ResourceFacts } from '../kit/resource-facts/index.js';
import { batchNeedsPrAccess, batchPreferHost, prAccessHosts } from './fleet-batch-remote.js';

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
