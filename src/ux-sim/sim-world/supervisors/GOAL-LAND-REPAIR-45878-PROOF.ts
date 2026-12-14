import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45878-PROOF',
  title: 'Landing requires same-head green evidence and review for the repaired PR',
  async run(ctx) {
    const oldHead = '08cb0925ab8f69d8b29bc3ed42fad5d91624aa17';
    const head = 'b'.repeat(40);
    const pr = { number: 45878, head, title: 'Organization secret backup', base: 'main',
      state: 'OPEN', draft: false, author: 'fixture', files: ['src/cli/secret-backup-gcs.ts'] } satisfies Facts['pr'];
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/cli/secret-backup-service.test.ts'] };
    const failed: ReviewRecord = { head: oldHead, verdict: 'fail', at: '2026-12-12T22:00:00Z',
      reviewer: 'fixture', must: 2, security: 0 };
    const passed: ReviewRecord = { head, verdict: 'pass', at: '2026-12-12T23:00:00Z',
      reviewer: 'fixture', must: 0, security: 0 };
    const admission = (reviews: ReviewRecord[]) => reviewAdmission({
      pr: pr.number, head, title: pr.title, labels: [], files: pr.files, pregateSecurity: null,
      landHold: null, reviews, waivers: [],
      carries: () => ({ same: false, unmeasured: false, reason: 'Different fixture head' }),
    }, loadReviewHoldPolicy());
    const facts: Facts = { pr, receipt, olderReceiptHead: null, focused: { pass: 9, fail: 0 },
      hold: null, security: [], landedBefore: false, reviewHold: admission([failed, passed]) };
    const awaitingSecurityReview = decide(facts);
    const stale = decide({ ...facts, receipt: null, olderReceiptHead: oldHead });
    const red = decide({ ...facts, focused: { pass: 8, fail: 1 } });
    const unreviewed = decide({ ...facts, reviewHold: admission([failed]) });
    if (awaitingSecurityReview.cls !== 'review-required' || stale.cls !== 'stale-head' || red.cls !== 'baseline-failing-focused'
      || unreviewed.cls !== 'review-required')
      return { ok: false, reason: 'Landing accepted stale, red, or unreviewed evidence', diff: JSON.stringify({ awaitingSecurityReview, stale, red, unreviewed }) };
    ctx.recorder.event('land.repair.admission', { sameHeadGreen: awaitingSecurityReview.cls, stale: stale.cls, red: red.cls, unreviewed: unreviewed.cls });
    return { ok: true };
  },
}];
