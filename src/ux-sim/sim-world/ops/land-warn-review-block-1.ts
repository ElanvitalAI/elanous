import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  createReviewIndex, loadReviewHoldPolicy, reviewAdmission, reviewHoldFingerprint, type ReviewHoldFacts,
} from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-WARN-REVIEW-BLOCK-1',
  title: 'Rejudge advisory warnings and retain holds on missing counts',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'stage-ledger');
    mkdirSync(ledger, { recursive: true });
    const reviews = createReviewIndex(ctx.universeRoot, () => true);
    const policy = { ...loadReviewHoldPolicy(), proofBlocksClearVerdict: true };
    const at = '2026-12-08T00:00:00Z';
    for (const [pr, head] of [
      [43732, '3a28d1e18ddda38983bced96ff777a5ce8ee62c2'],
      [43594, '6935a7430c420fd540b9082acb229450a2cab379'],
    ] as const) {
      const judge = (findings: unknown[], must: string[] | undefined) => {
        appendFileSync(join(ledger, 'review.jsonl'), JSON.stringify({
          phase: 'result', at, meta: { pr, head, reviewed: true, reviewer: 'fixture', verdict: 'warn',
            disposition: 'author-card', securityFindings: [], must, findings },
        }) + '\n');
        const facts: ReviewHoldFacts = {
          pr, head, title: 'Synthetic PR', files: [], labels: [], landHold: null, now: Date.parse(at),
          pregateSecurity: { status: 'REVIEW_REQUIRED', scanned: false, candidates: 0 },
          reviews: reviews(pr), waivers: [],
          carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
        };
        const decision = reviewAdmission(facts, policy);
        ctx.recorder.event('land.review-admission', { pr, findings, must, decision });
        return { decision, fingerprint: reviewHoldFingerprint(facts, policy) };
      };
      const before = judge([{ class: 'core', text: 'Open defect' }], []);
      const advisory = pr === 43732 ? [] : [{ class: 'edge', text: 'Follow-up' }];
      const after = judge(advisory, []);
      const missing = judge(advisory, undefined);
      if (before.decision.admit || before.decision.cls !== 'review-fail'
        || !after.decision.admit || after.decision.via !== 'clear'
        || before.fingerprint === after.fingerprint
        || missing.decision.admit || missing.decision.cls !== 'review-fail') {
        return { ok: false, diff: `PR ${pr}: expected hold, refreshed clear, then missing-count hold. Got ${JSON.stringify({ before, after, missing })}` };
      }
    }
    return { ok: true };
  },
}];
