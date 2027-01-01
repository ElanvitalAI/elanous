import { expect, test } from 'bun:test';
import { emptyReviewLoopState, planReviewTick, runKey, type ReviewLoopPolicy } from './index.js';

const policy: ReviewLoopPolicy = {
  overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1,
  retryExpireMin: 10, sameHeadRunMax: 2, stallMaxPerHead: 3,
  reviewWaitingMax: 0, trainRequestMaxAgeMin: 720,
}; // source: 내부 문서 `SIMKIT` — synthetic policy for this replay

test('one reviewer selection failure does not block the next review', () => {
  const now = new Date('2027-01-01T07:26:40.310Z');
  const waits = [66560, 50814].map(pr => ({ pr, head: String(pr), since: now.toISOString() }));
  const plan = planReviewTick({ now, state: emptyReviewLoopState(), waits, runStates: new Map(), hasResult: () => false, free: 1, policy,
    decide: pr => { if (pr === 66560) throw new Error('review cap unreadable'); return { reviewer: 'terra', line: 'available' }; },
  });
  expect(plan.steps.map(s => s.target)).toEqual([runKey(50814, '50814')]);
  expect(plan.held.map(h => h.why).join(' ')).toContain('review cap unreadable');
});
