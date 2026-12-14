import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyReviewRetry, emptyReviewLoopState, planReviewTick, reviewWaitsFromLedger, runKey, type ReviewLoopPolicy } from '../../../kit/review-loop/index.js';
import type { SimWorldScenario } from '../types.js';

// Baseline b84a3968b02027d150b904ee60bffb61d3c078b8, retryMax=1, retries=[0,1,2]:
// planReviewTick returned waiting=3, incident=review-loop:no-result:3@aaaaaaaaaaaa; expected active waiting=2.
const policy: ReviewLoopPolicy = { overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1, retryExpireMin: 60, sameHeadRunMax: 3, reviewWaitingMax: 0, trainRequestMaxAgeMin: 720 };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAITING-BASELINE',
  title: 'Temporary-ledger reproduction records the original inflated review-waiting count',
  async run(ctx) {
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const now = new Date('2026-12-08T12:00:00.000Z');
    const rows = [1, 2, 3].map(pr => ({ pr, head, at: '2026-12-01T00:00:00.000Z', event: 'decision', cls: 'review-required' }));
    const ledger = join(ctx.universeRoot, 'review-waiting-ledger.jsonl');
    writeFileSync(ledger, rows.map(row => JSON.stringify(row)).join('\n'));
    const waits = reviewWaitsFromLedger(readFileSync(ledger, 'utf8').split('\n').map(line => JSON.parse(line)));
    const state = emptyReviewLoopState();
    state.retryFailedAt = {};
    for (const [pr, count] of [[1, 0], [2, 1], [3, 2]] as const) {
      const key = runKey(pr, head);
      state.retries[key] = count;
      state.retryFailedAt[key] = now.toISOString();
    }
    const plan = planReviewTick({ waits, state, now, runStates: new Map(), hasResult: () => false, free: 0,
      decide: () => ({ reviewer: 'terra', line: '' }), policy });
    const classes = waits.map(wait => {
      const key = runKey(wait.pr, wait.head);
      return classifyReviewRetry(state.retries[key] ?? 0, state.retryFailedAt?.[key], wait.trainAskedAt, now, policy).exhausted;
    });
    const active = classes.filter(exhausted => !exhausted).length;
    const dead = classes.filter(exhausted => exhausted).length;
    ctx.recorder.event('review-waiting.baseline', { waiting: plan.waiting, classes, active, dead });
    if (plan.waiting !== 3 || active !== 2 || dead !== 1 || JSON.stringify(classes) !== '[false,false,true]' || plan.incidents.length !== 1 || plan.incidents[0]?.key !== 'review-loop:no-result:3@aaaaaaaaaaaa')
      return { ok: false, diff: `expected waiting=3, classes=[false,false,true], incident for #3; got waiting=${plan.waiting}, classes=${JSON.stringify(classes)}, incidents=${JSON.stringify(plan.incidents)}` };
    return { ok: true };
  },
}];
