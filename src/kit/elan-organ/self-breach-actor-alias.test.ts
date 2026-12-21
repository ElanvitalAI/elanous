// JUDGE-SELF-BREACH-ALIAS: an address with its own lever-table row keeps it even when liaison-map aliases it to a merged lead.
import { expect, test } from 'bun:test';
import { liveSubRxTick } from './rx-levers-live.js';
import { loadSelfBreachPolicy, liveSelfLevers, selfBreachActor } from './self-breach-act.js';
import { organId } from '../../loop-agent/organ-id.js';
import { liveSubRxTick } from './rx-levers-live.js';

test('JUDGE-BUTLER keeps its own self-breach row and levers while aliased to REVIEW-LOOP', () => {
  const policy = loadSelfBreachPolicy();
  expect(organId('JUDGE-BUTLER')).toBe('REVIEW-LOOP'); // #49137 alias stands (mail routing)
  expect(selfBreachActor('JUDGE-BUTLER', policy)).toBe('JUDGE-BUTLER');
  expect(policy.actors[selfBreachActor('JUDGE-BUTLER', policy)]!.kpi).toBe('greens_per_hour');
  expect(selfBreachActor('review-loop', policy)).toBe('REVIEW-LOOP');
  const levers = Object.keys(liveSelfLevers('JUDGE-BUTLER', '/nonexistent-state-root', policy));
  expect(levers).toContain('landed-review-core-request');
  expect(levers).toContain('judge-scene-request');
  expect(levers).not.toContain('reviewer-swap');
});

test('an alias with no row of its own still resolves to its lead', () => {
  const policy = { actors: { 'REVIEW-LOOP': loadSelfBreachPolicy().actors['REVIEW-LOOP']! } };
  expect(selfBreachActor('JUDGE-BUTLER', policy)).toBe('REVIEW-LOOP');
});

test('aliased workers do not tick their lead\'s TC rows from their own door', () => {
  for (const a of ['PR-LEAD', 'RAIL-CANARY', 'JUDGE-BUTLER']) {
    expect(organId(a)).not.toBe(a);
    expect(liveSubRxTick('/nonexistent-state-root', a)).toEqual({ result: null, why: null });
  }
});
