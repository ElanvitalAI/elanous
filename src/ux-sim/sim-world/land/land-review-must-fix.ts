import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TA-LAND-LAND-REVIEW-MUST-FIX',
  title: 'Landing follows same-head review admission across eight repeated refusals',
  async run(ctx) {
    const policy = loadReviewHoldPolicy();
    const files = ['src/oauth/refresh.ts'];
    const mustFix = ['Document the retry behavior'];
    for (let index = 0; index < 8; index++) {
      const pr = 1000 + index;
      const head = pr.toString(16).padStart(40, 'a');
      const review: ReviewRecord = { head, verdict: 'fail', reviewer: 'fixture', at: '2026-12-06T12:00:00Z', security: 0, must: 1 };
      const facts: Facts = {
        pr: { number: pr, head, title: 'Synthetic PR', author: 'fixture', base: 'main', state: 'OPEN', draft: false, files },
        receipt: { dir: ctx.universeRoot, head, host: 'fixture', focused: ['test/example.test.ts'], rawDir: ctx.universeRoot },
        olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false,
      };
      const admission = (row: ReviewRecord) => reviewAdmission({
        pr, head, title: facts.pr.title, labels: [], files, pregateSecurity: null, landHold: null,
        reviews: [row], waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'Different synthetic head' }),
      }, policy);
      const reviewHold = admission(review);
      const terra = { verdict: review.verdict, mustFix, securityFindings: [] };
      const prior = decide({ ...facts, terra });
      const actual = decide({ ...facts, terra, reviewHold });
      const knownFinding = decide({
        ...facts, terra: { ...terra, securityFindings: ['Synthetic security finding'] },
        reviewHold: admission({ ...review, security: 1 }),
      });
      const { security: _security, ...unknownReview } = review;
      const unknown = decide({ ...facts, terra, reviewHold: admission(unknownReview) });
      ctx.recorder.event('land.review-admission', { pr, head, prior, actual, knownFinding, unknown });
      if (prior.cls !== 'review-must-fix' || actual.action !== 'land' || !actual.why.includes('must 1 → FU')
          || knownFinding.cls !== 'security-finding' || unknown.action !== 'refuse' || unknown.cls !== 'review-must-fix') {
        return { ok: false, diff: `PR ${pr}: expected legacy refusal, admitted follow-up, security refusal, and unknown refusal. Got ${JSON.stringify({ prior, actual, knownFinding, unknown })}` };
      }
    }
    return { ok: true };
  },
}];
