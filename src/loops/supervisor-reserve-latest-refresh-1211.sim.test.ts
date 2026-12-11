// LATEST-REFRESH-STARVED-WAIVER-HELD (12-11): the review-waiver priority set read heads through prNow, which fails closed once
// local-git-latest is older than stale_max_sec — and its 3-min refresher (cron-latest-refresh-e8f2) ⊕ the review-waiver tick were
// ordinary runs, deferred «hq_max − supervisor reserve 8 reached for ordinary runs» 14 of 15 windows (12-10 21:39Z → 22:24Z).
// SUPERVISOR-RESERVE-RESHAPE (12-11 16:5x): they stopped being hand-listed members. review-waiver is a train-manager KPI input
// (review_waiver_decision_age_min) and the refresher is an exception classed as a batch by its 65-min cron-port deadline — both run
// first in line in the ordinary share, which partition now keeps open while the reserve is full (the floor that was 0 that night).
import { expect, test } from 'bun:test';
import { admitLaneLaunch, classifyReserve, loadRunTimeoutPolicy, type SlotHolder } from './trigger-launch.js';

const policy = classifyReserve(loadRunTimeoutPolicy(), [{ graphId: 'cron-latest-refresh-e8f2', goalDeadlineMin: 65 }, { graphId: 'review-waiver', goalDeadlineMin: 20 }]);
const ids = ['cron-latest-refresh-e8f2', 'review-waiver'] as const;
const reserveFull: SlotHolder[] = policy.reserve!.graphs.slice(0, policy.reserve!.slots).map(graphId => ({ graphId, live: true }));

test('both are first-in-line ordinary (KPI input · batch exception), not reserve members', () => {
  for (const id of ids) { expect(policy.reserve!.inputs).toContain(id); expect(policy.reserve!.graphs).not.toContain(id); }
  expect(policy.reserve!.excluded?.['cron-latest-refresh-e8f2']).toBe('batch · run cap 3900s > 1800s');
});

test('with the reserve full, their first attempts still start in the ordinary share (the 12-10 night floor was 0)', () => {
  for (const id of ids) expect(admitLaneLaunch(policy, id, 'think', reserveFull, 1)).toEqual({ ok: true });
  const both: SlotHolder[] = [...reserveFull, { graphId: ids[0], live: true }];
  expect(admitLaneLaunch(policy, ids[1], 'think', both, 1)).toEqual({ ok: true });
});

test('the ordinary share has a ceiling too: hq_max − slots ordinary holders → the next one waits', () => {
  const ordinaryFull: SlotHolder[] = Array.from({ length: policy.hqMax - policy.reserve!.slots }, (_, i) => ({ graphId: `cron-short-${i}`, live: true }));
  const r = admitLaneLaunch(policy, ids[1], 'think', [...reserveFull, ...ordinaryFull], 1);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.why).toContain('reached for ordinary runs');
});
