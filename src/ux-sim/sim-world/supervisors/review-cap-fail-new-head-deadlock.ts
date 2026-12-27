// REVIEW-CAP-FAIL-NEW-HEAD-DEADLOCK — Capped PR with open core FAIL gets one rereview on new head and cannot land without fresh verdict
import { decideReviewCapPolicy, REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { landRereviewHead } from '../../../agent-substrate/self-review-cli.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { deadlockScene } from './GOAL-REVIEW-CAP-LAND-REREVIEW-DEADLOCK-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-CAP-FAIL-NEW-HEAD-DEADLOCK',
    title: 'Capped PR with open core FAIL gets one rereview on new head and cannot land without fresh verdict',
    async run(ctx) {
      const policy = loadReviewHoldPolicy();
      const pr = 50796;
      const oldHead = 'a'.repeat(40);
      const newHead = 'b'.repeat(40);
      const now = Date.parse(policy.absenceDelegation!.grantedAt) + 3600000;
      const openCoreFail: ReviewRecord = {
        head: oldHead,
        verdict: 'fail',
        reviewer: 'reviewer',
        at: new Date(now - 1000).toISOString(),
        security: 0,
        must: 1,
        proof: { findings: [{ class: 'core', text: 'open core finding' }] },
      };
      const baseFacts: ReviewHoldFacts = {
        pr,
        head: newHead,
        title: 'fix: resolve core finding',
        labels: [],
        files: ['src/land-graph/review-hold.ts'],
        landHold: null,
        pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 },
        postLand: true,
        reviews: [openCoreFail],
        waivers: [],
        now,
        carries: () => ({ same: false, unmeasured: false, reason: 'changed' }),
        repairPush: () => false,
      };

      // C1a: A new head fixing an open-core FAIL cannot land without a fresh verdict.
      const before = reviewAdmission(baseFacts, policy);
      if (
        before.admit !== false ||
        before.cls !== 'review-required' ||
        !before.why.includes('FAIL-HISTORY-CORE-REREVIEW:') ||
        !before.why.includes('core fix awaiting delta verdict')
      ) {
        return simWorldFailure(
          `Expected unreviewed new head after open-core FAIL to be held as review-required with FAIL-HISTORY-CORE-REREVIEW and delta-verdict reason; observed ${JSON.stringify(before)}.`,
        );
      }

      // C1b: At the review cap, landRereviewHead grants exactly one rereview opportunity for newHead.
      const ledgerRows = [{ event: 'decision', pr, head: newHead, cls: before.cls, why: before.why }];
      const releaseOnce = landRereviewHead(ledgerRows, String(pr), newHead, [oldHead], false);
      const doorOnce = decideReviewCapPolicy({
        pr: String(pr),
        head: newHead,
        previousReviewCount: REVIEW_CAP_R5_LIMIT,
        opAllowlisted: false,
        r1CoreOpen: false,
        landRereviewHead: releaseOnce,
      });
      if (releaseOnce !== newHead || doorOnce.allowed !== true) {
        return simWorldFailure(
          `Expected capped PR to regain one rereview opportunity for newHead; observed releaseOnce=${String(releaseOnce)}, doorOnce=${JSON.stringify(doorOnce)}.`,
        );
      }

      // E1: Once newHead is already reviewed (or without a release), the cap stays closed and an unverified head cannot land.
      const releaseAfterReview = landRereviewHead(ledgerRows, String(pr), newHead, [oldHead, newHead], false);
      const doorAfterReview = decideReviewCapPolicy({
        pr: String(pr),
        head: newHead,
        previousReviewCount: REVIEW_CAP_R5_LIMIT,
        opAllowlisted: false,
        r1CoreOpen: false,
        landRereviewHead: releaseAfterReview,
      });
      if (releaseAfterReview !== undefined || doorAfterReview.allowed !== false) {
        return simWorldFailure(
          `Expected cap to grant only one rereview opportunity; observed releaseAfterReview=${String(releaseAfterReview)}, doorAfterReview=${JSON.stringify(doorAfterReview)}.`,
        );
      }

      // C1c: After the fresh PASS verdict on newHead, reviewAdmission admits landing.
      const after = reviewAdmission(
        {
          ...baseFacts,
          reviews: [
            openCoreFail,
            { head: newHead, verdict: 'pass', reviewer: 'reviewer', at: new Date(now).toISOString(), security: 0, must: 0 },
          ],
        },
        policy,
      );
      if (after.admit !== true) {
        return simWorldFailure(`Expected newHead with fresh pass verdict to be admitted; observed ${JSON.stringify(after)}.`);
      }

      // C1d: Existing GOAL-REVIEW-CAP-LAND-REREVIEW-DEADLOCK-PROOF live & mutated checks remain green.
      const deadlockLive = deadlockScene(false);
      const deadlockMutated = deadlockScene(true);
      if (!deadlockLive.before || !deadlockLive.allowed || !deadlockLive.after || !deadlockMutated.before || deadlockMutated.allowed || deadlockMutated.after) {
        return simWorldFailure(`Expected deadlockScene live/mutated invariants to hold; observed ${JSON.stringify({ deadlockLive, deadlockMutated })}.`);
      }

      ctx.recorder.event('review.cap-fail-new-head-deadlock', {
        beforeCls: before.cls,
        releaseOnce: releaseOnce === newHead,
        doorOnceAllowed: doorOnce.allowed,
        doorAfterReviewAllowed: doorAfterReview.allowed,
        afterAdmit: after.admit,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 5 });
      return { ok: true };
    },
  },
];
