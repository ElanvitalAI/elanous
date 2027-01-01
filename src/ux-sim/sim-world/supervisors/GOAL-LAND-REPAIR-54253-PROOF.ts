import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { simWorldScenarios as securityFuProof } from '../land/goal-security-fu-49030-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const oldHead = '623ba86f5b9b48f0e4d408eef37b5596cf99b76c';
const newHead = 'e5c25906f9417594f9651558ef4f61ca982f56d3';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54253-PROOF',
  title: 'PR 54253 pins blocked, conflicting, stale, or red heads and lands the repaired head with a green receipt and passing review',
  async run(ctx) {
    try {
      assert.deepEqual(await securityFuProof[0]!.run(ctx), { ok: true });

      let pr: PrInfo = {
        number: 54253,
        head: oldHead,
        base: 'main',
        state: 'OPEN',
        draft: false,
        title: 'fleet: SECURITY-FU-49030 — allow SPA omitted-method forms while blocking GET secret submission',
        author: 'OP',
        files: ['src/browser-shared/site-credentials.ts'],
      };
      let receiptHead = oldHead;
      let receiptRed: Receipt['red'] | undefined;
      const policy = loadReviewHoldPolicy();
      const reviews: ReviewRecord[] = [{
        head: oldHead,
        verdict: 'fail',
        reviewer: 'terra',
        at: '2026-12-27T16:00:00Z',
        security: 0,
        must: 1,
        proof: { findings: [{ class: 'core', text: 'src/browser-shared/site-credentials.ts:137 POST enforcement breaks SPA omitted-method login forms.' }] },
      }];
      let terraReview: { verdict: string; securityFindings: string[]; mustFix?: string[] } | null = {
        verdict: 'fail',
        securityFindings: [],
        mustFix: ['src/browser-shared/site-credentials.ts:137 POST enforcement breaks SPA omitted-method login forms.'],
      };

      const makeDeps = (caseName: string, mode: 'shadow' | 'live', landCalls: { count: number }): LandDeps => ({
        now: () => new Date('2026-12-28T00:00:00Z'),
        stateRoot: join(ctx.universeRoot, caseName),
        mode,
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && wanted === receiptHead ? {
          head: wanted,
          dir: ctx.universeRoot,
          rawDir: ctx.universeRoot,
          host: 'synthetic',
          focused: ['src/browser-shared/credential-submit-security.test.ts'],
          focusedExit: 0,
          ...(receiptRed ? { red: receiptRed } : {}),
        } : null,
        olderReceiptHead: (number, wanted) => number === pr.number && wanted !== receiptHead ? receiptHead : null,
        reviewHold: (target, receipt) => reviewAdmission({
          pr: target.number,
          head: target.head,
          title: target.title,
          files: target.files,
          labels: [],
          landHold: null,
          pregateSecurity: receipt ? { status: 'REVIEW_REQUIRED', candidates: 1 } : null,
          reviews,
          waivers: [],
          now: Date.parse('2026-12-28T00:00:00Z'),
          carries: () => ({ same: false, unmeasured: false, reason: 'repaired head changes site-credentials.ts' }),
        }, policy),
        focused: () => ({ pass: 3, fail: 0 }),
        security: () => [],
        terra: () => terraReview,
        land: async (_pr, got) => {
          landCalls.count++;
          assert.equal(got.head, newHead);
          return { rc: 0, text: 'synthetic merge' };
        },
        post: () => {},
        record: () => {},
        decideBudgetSec: 180,
        orderPriority: /\bp1\b/u,
      });

      const calls = { count: 0 };
      const blocked = (await tickLand(makeDeps('blocked', 'shadow', calls))).decisions[0];
      assert.equal(blocked?.cls, 'review-must-fix');
      assert.equal(calls.count, 0);

      pr = { ...pr, head: newHead };
      terraReview = null;
      const stale = (await tickLand(makeDeps('stale', 'shadow', calls))).decisions[0];
      assert.equal(stale?.cls, 'stale-head');
      assert.equal(calls.count, 0);

      receiptHead = newHead;
      receiptRed = { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' };
      const conflict = (await tickLand(makeDeps('conflict', 'shadow', calls))).decisions[0];
      assert.equal(conflict?.cls, 'merge-conflict');
      assert.equal(calls.count, 0);

      receiptRed = { failed: [{ name: 'changed-tsc', exit: 1 }] };
      const red = (await tickLand(makeDeps('red', 'shadow', calls))).decisions[0];
      assert.equal(red?.cls, 'pregate-red');
      assert.equal(calls.count, 0);

      receiptRed = undefined;
      const unreviewed = (await tickLand(makeDeps('unreviewed', 'shadow', calls))).decisions[0];
      assert.equal(unreviewed?.cls, 'review-required');
      assert.equal(calls.count, 0);

      terraReview = { verdict: 'pass', securityFindings: [] };
      reviews.push({ head: newHead, verdict: 'pass', reviewer: 'terra', at: '2026-12-28T00:00:00Z', security: 0 });
      const greenResult = await tickLand(makeDeps('green', 'live', calls));
      const ready = greenResult.decisions[0];
      assert.equal(greenResult.error, undefined);
      assert.equal(ready?.action, 'land');
      assert.equal(ready?.head, newHead);
      assert.equal(calls.count, 1);
      assert.equal(greenResult.landed.includes(pr.number), true);

      ctx.recorder.event('land.repair.54253', {
        blocked: blocked?.cls,
        stale: stale?.cls,
        conflict: conflict?.cls,
        red: red?.cls,
        unreviewed: unreviewed?.cls,
        ready: ready?.action,
        head: ready?.head,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('PR 54253 landing repair proof failed', String(error));
    }
  },
}];
