import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { world } from './review-loop.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { projectReviewLedger, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { trainRequestWaits } from '../../../kit/review-loop/waits.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-UNKNOWN-REREAD-LOOP',
  title: 'Unknown review findings are reread once before adjudication',
  async run(ctx) {
    const placeholder = 'PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).';
    const shipped = loadReviewHoldPolicy();
    const runCase = async (allowance: number, pr: number) => {
      const head = `${pr.toString(16).padStart(8, '0')}${'ab'.repeat(16)}`;
      let root = '';
      const w = world({ universeRoot: join(ctx.universeRoot, `case-${allowance}`) }, {
        prs: [pr], cap: 1, codex: 'L0', claude: true, grok: true,
        outcome: () => ({ kind: 'result', verdict: 'FAIL', mustFix: [placeholder] }),
        trainRequests: (now, maxAge) => {
          const read = liveReviewIo(root)!.store.read();
          return read.ok ? trainRequestWaits(projectReviewLedger(read.rows), now, maxAge) : [];
        },
      });
      root = w.stateRoot;
      const io = { ...liveReviewIo(root)!, unknownCountReread: allowance };
      const ask = { pr, head, actor: 'TRAIN', via: 'land-train' as const };
      const date = new Date('2027-01-04T00:00:00Z');
      requestReview(io, ask, date);
      recordReviewResult(io, { ...ask, reviewer: 'terra', reviewed: true, verdict: 'FAIL', must: [placeholder], securityFindings: [] }, new Date(+date + 60000));
      // The legacy projection stands throughout the second run until its writer replaces it.
      writeFileSync(join(w.results, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'FAIL', headCommit: head, reviewer: 'terra', mustFix: [placeholder], securityFindings: [] }));
      const policy = { ...shipped, unknownCountReread: allowance };
      const admission = () => reviewAdmission({ pr, head, title: 'sim', labels: [], files: ['src/sim/feature.ts'], landHold: null,
        pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, now: Date.parse('2027-01-04T01:00:00Z'),
        reviews: createReviewIndex(root, () => true)(pr), waivers: [],
        carries: () => ({ same: false, unmeasured: false, reason: 'one head' }) }, policy);
      const first = admission();
      // Adopt and settle the first result before the train asks. The old file still exists.
      await w.tick(0);
      const next = requestReview(io, ask, new Date('2027-01-04T01:01:00Z'));
      await w.tick(1);
      await w.tick(2);
      const runningWithOldResult = w.state().runs.length;
      for (const t of [5, 10, 15]) await w.tick(t);
      const second = admission();
      return { asks: w.spawned.length, trainAccepted: next.ok && !next.deduped,
        first: first.admit ? 'admit' : first.cls, second: second.admit ? 'admit' : second.cls, runningWithOldResult, running: w.state().runs.length };
    };
    const one = await runCase(1, 49111 + ctx.seed * 2);
    const zero = await runCase(0, 49112 + ctx.seed * 2);
    const observed = { one, zero, shippedPolicy: shipped.unknownCountReread };
    if (one.asks !== 1 || !one.trainAccepted || one.first !== 'review-required' || one.second !== 'review-fail' || one.runningWithOldResult !== 1 || one.running !== 0
      || zero.asks !== 0 || zero.trainAccepted || zero.first !== 'review-fail' || shipped.unknownCountReread !== 0)
      return { ok: false, reason: 'unknown rereview did not converge', diff: JSON.stringify(observed) };
    return { ok: true };
  },
}];
