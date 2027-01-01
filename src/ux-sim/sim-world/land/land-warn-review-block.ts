import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission, reviewHoldFingerprint, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  { number: 43732, head: '3a28d1e18ddda38983bced96ff777a5ce8ee62c2', coreClear: undefined },
  { number: 43594, head: '6935a7430c420fd540b9082acb229450a2cab379', coreClear: true },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-WARN-REVIEW-BLOCK',
  title: 'Same-head WARN reviews through the land tick: a plain WARN follows the clear list, an advisory one lands, an open core holds',
  async run(ctx) {
    const root = ctx.universeRoot;
    const prs: PrInfo[] = cases.map(({ number, head }) => ({
      number, head, title: 'Synthetic review replay', author: 'fixture', files: [],
      base: 'main', state: 'OPEN', draft: false,
    }));
    const now = new Date('2026-12-08T00:00:00Z');
    const ledger = join(root, 'stage-ledger');
    mkdirSync(ledger, { recursive: true });
    writeFileSync(join(ledger, 'review.jsonl'), cases.map(({ number: pr, head, coreClear }) => JSON.stringify({
      phase: 'result', at: now.toISOString(),
      meta: { pr, head, verdict: 'warn', reviewed: true, reviewer: 'fixture', disposition: 'author-card',
        must: [], securityFindings: [], findings: [{ text: 'Follow-up', class: 'edge' }], coreClear },
    })).join('\n') + '\n');

    const readReviews = createReviewIndex(root, () => true);
    const policy = { ...loadReviewHoldPolicy(), proofBlocksClearVerdict: true };
    let current = { ...policy, clearVerdicts: policy.clearVerdicts.filter(verdict => verdict !== 'warn') };
    const facts = (pr: PrInfo): ReviewHoldFacts => ({
      pr: pr.number, title: pr.title, head: pr.head, labels: [], files: pr.files, landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', scanned: false, candidates: 0 },
      reviews: readReviews(pr.number), waivers: [],
      carries: () => ({ same: false, unmeasured: false, reason: 'different synthetic head' }),
      now: now.getTime(), // the scene's own day (12-08) · inside the 11-03 absence delegation
    });
    const deps: LandDeps = {
      stateRoot: root, mode: 'shadow', slots: prs.length, now: () => now,
      listPrs: async () => prs, prNow: async n => prs.find(pr => pr.number === n) ?? null,
      receipt: (_pr, head) => ({ dir: root, head, host: 'fixture', rawDir: root, focused: ['fixture.test.ts'] }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      reviewHold: pr => reviewAdmission(facts(pr), current),
      reviewHoldFp: pr => reviewHoldFingerprint(facts(pr), current),
      land: async () => { throw new Error('synthetic run must never merge'); },
      record: () => {}, post: () => {},
      incremental: { mainSha: () => prs[0]!.head, mainChangedFiles: () => new Set(), receiptFingerprint: () => 'same' },
    };

    const before = await tickLand(deps);
    current = { ...policy, clearVerdicts: [...policy.clearVerdicts] };
    const after = await tickLand(deps);
    const warm = await tickLand(deps);
    for (const pr of prs) {
      const prior = before.decisions.find(d => d.pr === pr.number);
      const actual = after.decisions.find(d => d.pr === pr.number);
      ctx.recorder.event('land.review-admission', { pr: pr.number, prior, actual });
      // A WARN without a settled proof follows the clear list: refused while warn does not clear, landed once it does.
      // SECURITY-PRE-LAND-GATE-REMOVE (#45932 · 대표 12-07 21:51 «보안 리뷰 = 전부 사후 · 착지 먼저»): a same-head WARN whose proof is settled
      // as core-clear (only edge findings) clears whatever the clear list says, and a receipt without a candidate scan asks nothing before landing.
      const advisory = cases.find(c => c.number === pr.number)?.coreClear === true;
      const expected = advisory ? ['land', 'land'] : ['review-must-fix', 'land'];
      if ((advisory ? prior?.action : prior?.cls) !== expected[0] || actual?.action !== expected[1]) {
        return { ok: false, diff: `PR ${pr.number}: expected ${expected.join(' → ')}, got ${JSON.stringify({ prior, actual })}` };
      }
    }
    const flipped = cases.filter(c => c.coreClear !== true).length;
    if (after.incremental?.reasons?.['hold-changed'] !== flipped || warm.incremental?.reused !== prs.length) {
      return { ok: false, diff: `Expected the cached decisions to be reused. Got ${JSON.stringify([after.incremental, warm.incremental])}` };
    }
    const fixture = facts(prs[0]!);
    const row = fixture.reviews[0]!;
    const blocked = reviewAdmission({
      ...fixture,
      reviews: [{ ...row, proof: { findings: [{ text: 'Open defect', class: 'core' }] } }],
    }, current);
    ctx.recorder.event('land.review-admission-edge', { blocked });
    if (blocked.admit || blocked.cls !== 'review-fail') {
      return { ok: false, diff: `Expected an open core finding to keep the review hold. Got ${JSON.stringify(blocked)}` };
    }
    return { ok: true };
  },
}];
