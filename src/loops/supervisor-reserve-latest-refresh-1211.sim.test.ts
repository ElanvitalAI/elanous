// LATEST-REFRESH-STARVED-WAIVER-HELD (12-11): the review-waiver priority set read heads through prNow, which fails closed once
// local-git-latest is older than stale_max_sec — and its 3-min refresher (latest-refresh) ⊕ the review-waiver tick were
// ordinary runs, deferred «hq_max − supervisor reserve 8 reached for ordinary runs» 14 of 15 windows (12-10 21:39Z → 22:24Z).
// The bounded refresh uses the supervisor reserve. Review-waiver keeps its landing-critical share.
import { expect, test } from 'bun:test';
import { admitLaneLaunch, classifyReserve, loadRunTimeoutPolicy, type SlotHolder } from './trigger-launch.js';

const policy = classifyReserve(loadRunTimeoutPolicy(), [{ graphId: 'latest-refresh', goalDeadlineMin: 65 }, { graphId: 'review-waiver', goalDeadlineMin: 20 }]);
const ids = ['latest-refresh', 'review-waiver'] as const;
const reserveFull: SlotHolder[] = policy.reserve!.graphs.slice(0, policy.reserve!.slots).map(graphId => ({ graphId, live: true }));
test('ordinary saturation admits the bounded refresh, but never its retry', () => {
  const full = Array.from({ length: policy.hqMax - policy.reserve!.slots }, (_, i) => ({ graphId: `ordinary-${i}`, live: true }));
  expect(admitLaneLaunch(policy, ids[0], 'think', full, 1)).toEqual({ ok: true });
  expect(admitLaneLaunch(policy, ids[0], 'think', full, 2).ok).toBe(false);
  expect(policy.reserve!.inputs).toContain(ids[1]);
});

test('the refresher respects a full supervisor reserve while review-waiver can still start', () => {
  expect(admitLaneLaunch(policy, ids[0], 'think', reserveFull, 1).ok).toBe(false);
  expect(admitLaneLaunch(policy, ids[1], 'think', reserveFull, 1)).toEqual({ ok: true });
});
