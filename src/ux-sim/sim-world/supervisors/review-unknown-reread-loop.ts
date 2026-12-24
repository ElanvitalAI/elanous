import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './review-loop.js';
import { loadReviewStagePolicy, memoryReviewLedgerStore, recordReviewResult, requestReview, type ReviewIo } from '../../../kit/stage-ledger/review.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-UNKNOWN-REREAD-LOOP',
  title: 'Unknown review findings are reread once before adjudication',
  async run(ctx) {
    const pr = 49111;
    const head = `${pr.toString(16).padStart(8, '0')}${'ab'.repeat(16)}`;
    const placeholder = 'PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).';
    const w = world(ctx, { prs: [pr], cap: 1, codex: 'L0', claude: true, grok: true,
      outcome: () => ({ kind: 'result', verdict: 'FAIL', mustFix: [placeholder] }) });
    writeFileSync(join(w.results, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'FAIL', headCommit: head, reviewer: 'terra', mustFix: [placeholder], securityFindings: [],
    }));
    const store = memoryReviewLedgerStore();
    const io: ReviewIo = { store, policy: loadReviewStagePolicy().policy! };
    const ask = { pr, head, actor: 'TRAIN', via: 'land-train' as const };
    const date = new Date('2027-01-04T00:00:00Z');
    requestReview(io, ask, date);
    recordReviewResult(io, { ...ask, reviewer: 'terra', reviewed: true, verdict: 'FAIL', must: [placeholder], securityFindings: [] }, new Date(+date + 60000));
    const next = requestReview(io, ask, new Date(+date + 120000));
    await w.tick(0);
    await w.tick(5);
    await w.tick(10);
    const dir = join(ctx.universeRoot, 'admission', 'stage-ledger');
    mkdirSync(dir, { recursive: true });
    const reviewer = resourceFacts().review.primary;
    const row = (id: string, at: string) => JSON.stringify({ phase: 'result', id, at,
      meta: { reviewed: true, verdict: 'fail', pr, head, reviewer, model: reviewer, must: [placeholder], securityFindings: [], findings: [{ text: placeholder, class: 'core' }] } });
    const ledger = join(dir, 'review.jsonl');
    const policy = loadReviewHoldPolicy();
    const admission = () => reviewAdmission({ pr, head, title: 'sim', labels: [], files: ['src/sim/feature.ts'], landHold: null,
      pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 }, postLand: true, now: Date.parse('2027-01-04T01:00:00Z'),
      reviews: createReviewIndex(join(ctx.universeRoot, 'admission'), () => true)(pr), waivers: [],
      carries: () => ({ same: false, unmeasured: false, reason: 'one head' }) }, policy);
    const first = row('rv-1', '2027-01-04T00:00:00Z');
    writeFileSync(ledger, `${first}\n`);
    const one = admission();
    writeFileSync(ledger, `${first}\n${row('rv-2', '2027-01-04T00:40:00Z')}\n`);
    const two = admission();
    const observed = { asks: w.spawned.length, trainAccepted: next.ok && !next.deduped, policy: policy.unknownCountReread,
      first: one.admit ? 'admit' : one.cls, second: two.admit ? 'admit' : two.cls };
    if (observed.asks !== 1 || !observed.trainAccepted || observed.policy !== 1 || observed.first !== 'review-required' || observed.second !== 'review-fail')
      return { ok: false, reason: 'unknown rereview did not converge', diff: JSON.stringify(observed) };
    return { ok: true };
  },
}];
