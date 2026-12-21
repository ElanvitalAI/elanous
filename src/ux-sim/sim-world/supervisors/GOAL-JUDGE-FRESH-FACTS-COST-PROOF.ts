import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { createFreshFacts } from '../../../kit/pr-facts/port.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import { reviewFacts } from '../../../kit/requirement-judge/review-index.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { reviewGapLedgerPath } from '../../../kit/stage-ledger/review.js';
import { batchMeta } from '../../../kit/pr-facts/meta-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-FRESH-FACTS-COST-PROOF',
  title: 'Judge reads 600 merged PRs against a changing 50k-row review ledger',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'judge-cost-'));
    const path = stageLedgerPath(root, 'review');
    mkdirSync(dirname(path));
    const head = 'a'.repeat(40), model = resourceFacts().review.primary;
    const row = (pr: number, clear = true) => JSON.stringify({ stage: 'review', subject: pr + '@' + head,
      at: '2026-01-01', id: String(pr), meta: { state: 'result', reviewed: true, reviewer: model, model,
        verdict: clear ? 'warn' : 'fail', disposition: clear ? 'clear' : 'author-card', must: clear ? [] : ['hold'] } }) + '\n';
    writeFileSync(path, Array.from({ length: 50_000 }, (_, i) => row(i + 1)).join(''));
    const prs = Array.from({ length: 600 }, (_, i) => i + 1);
    const land = join(root, 'ledger.jsonl');
    const landed = (pr: number, sha: string) => JSON.stringify({ pr, head: sha, event: 'landed' }) + '\n';
    writeFileSync(land, prs.map(n => landed(n, head)).join(''));
    let calls = 0, busy = 0, peak = 0;
    const batch = await batchMeta(root, prs, {}, prs.length, 2, 1000, async (_, query) => {
      calls++;
      peak = Math.max(peak, ++busy);
      await Promise.resolve();
      busy--;
      return Object.fromEntries([...query.matchAll(/p(\d+):pullRequest/g)].map(([, n]) => ['p' + n,
        { number: Number(n), headRefOid: head, baseRefOid: head, state: 'MERGED', changedFiles: 1, labels: { nodes: [] }, title: '', body: '', headRefName: 'branch',
          files: { nodes: [{ path: 'test.ts' }], pageInfo: { hasNextPage: false } } }]));
    }, { calls: 6, size: 100 });
    if (calls !== 6 || peak !== 2 || batch.size !== prs.length) return { ok: false, diff: 'metadata fanout' };
    let fetches = 0, blocked = false;
    const fresh = createFreshFacts({ cacheDir: root, merged: new Map(prs.map(n => [n, head])), landedHead: n => indexLandLedger(land).landedHead(n),
      prMeta: n => { fetches++; return batch.get(n)!; }, receipt: () => null, security: () => blocked ? ['stop'] : [],
      contractReview: (n, h) => contractReviewAtLanded(root, n, h) }, cell => [Number(cell.id)]);
    const cell = { id: '1', status: 'yellow' };
    const first = fresh(cell);
    const cached = reviewFacts(root, 1);
    if (!first.get(1)?.reviewCoreClear || !('projection' in cached)) return { ok: false, diff: 'initial review' };
    appendFileSync(path, row(2, false));
    blocked = true;
    const next = fresh(cell, first).get(1);
    const hit = reviewFacts(root, 1);
    if (!('projection' in hit) || cached.projection !== hit.projection || fetches !== 1 ||
        next?.securityFindings[0] !== 'stop') return { ok: false, diff: 'cache miss or stale security' };
    const change = 'b'.repeat(40);
    appendFileSync(land, landed(1, change));
    const moved = fresh(cell).get(1);
    if (moved?.landedHead !== change || moved.reviewCoreClear) return { ok: false, diff: 'wrong head' };
    appendFileSync(land, landed(1, head));
    appendFileSync(path, row(1, false));
    if (fresh(cell).get(1)?.reviewCoreClear !== false) return { ok: false, diff: 'stale same-head review' };
    appendFileSync(reviewGapLedgerPath(root), '{broken');
    if (fresh({ ...cell, id: '3' }).get(3)?.reviewCoreClear !== false) return { ok: false, diff: 'corrupt gap accepted' };
    writeFileSync(reviewGapLedgerPath(root), '');
    const start = performance.now();
    const samples = prs.map(n => {
      const before = performance.now();
      if (fresh({ ...cell, id: String(n) }).get(n)?.reviewCoreClear !== (n > 2)) throw Error('wrong review ' + n);
      return performance.now() - before;
    });
    const ms = performance.now() - start, p50 = samples.sort((a, b) => a - b)[300]!;
    ctx.recorder.event('judge.fresh', { cells: prs.length, underBudget: p50 <= 500, calls });
    return p50 <= 500 && ms <= 594_000 ? { ok: true } : { ok: false, diff: JSON.stringify({ ms, p50 }) };
  },
}];
