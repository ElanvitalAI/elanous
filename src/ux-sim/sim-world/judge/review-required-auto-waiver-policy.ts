// LAND-REPAIR-41588-1 — exercise the real review ledger projection.
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger, readLandReview, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-REQUIRED-AUTO-WAIVER-POLICY',
  title: 'Non-security review failures are waived while security-4 remains blocking',
  async run(ctx) {
    const store = memoryReviewLedgerStore();
    const policy = loadReviewStagePolicy();
    if (!policy.policy) return { ok: false, diff: 'review policy unavailable' };
    const io = { store, policy: policy.policy };
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    for (const [pr, scope] of [[701, undefined], [702, 'security-4']] as const) {
      if (!requestReview(io, { pr, head, scope, actor: 'REVIEW-LOOP', via: 'review-loop' }).ok ||
          !recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', model: resourceFacts().review.primary, reviewed: true, verdict: 'fail', must: ['must fix'], securityFindings: [] }).ok) {
        return { ok: false, diff: `review record failed for ${pr}` };
      }
    }
    const projection = projectReviewLedger(store.read().rows);
    const functional = readLandReview(projection, 701, head);
    const security = readLandReview(projection, 702, head);
    ctx.recorder.event('review-policy:observed', { functional, security });
    if (JSON.stringify(security) !== JSON.stringify({ verdict: 'fail', securityFindings: [], mustFix: ['must fix'] })) return { ok: false, diff: 'security-4 failure was not blocked' };
    if (JSON.stringify(functional) !== JSON.stringify({ verdict: 'warn', securityFindings: [] })) return { ok: false, diff: 'non-security failure was not waived' };
    return { ok: true };
  },
}];
