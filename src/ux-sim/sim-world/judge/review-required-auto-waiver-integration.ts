// LAND-REPAIR-41588-2: stage ledger through live review admission and actual landing graph.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import { acceptReviewRecord, resourceFacts } from '../../../kit/resource-facts/index.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-REQUIRED-AUTO-WAIVER-INTEGRATION',
  title: 'Live review waiver lands non-security FAIL but blocks security-4 finding',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-integration');
    const reviewDir = join(root, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const io = liveReviewIo(root);
    if (!io) return { ok: false, diff: 'live review IO unavailable' };
    const head = '11223344556677889900aabbccddeeff00112233';
    const model = resourceFacts().review.primary;
    const prs: PrInfo[] = [
      { number: 60101, head, base: 'main', draft: false, state: 'OPEN', title: 'non-security mustFix', author: 'SIM', files: ['src/oauth/token.ts'] },
      { number: 60103, head, base: 'main', draft: false, state: 'OPEN', title: 'security finding', author: 'SIM', files: ['src/oauth/token.ts'] },
    ];
    for (const pr of prs) {
      const dir = join(root, `receipt-${pr.number}`);
      mkdirSync(dir, { recursive: true });
      const bytes = JSON.stringify({ pr: pr.number, head, host: 'simhost', status: 'GREEN', security: { status: 'OK', candidates: [] } });
      writeFileSync(join(dir, 'receipt.json'), bytes);
      writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ pr: pr.number, head, host: 'simhost', status: 'GREEN', receipt: join(dir, 'receipt.json'), receiptSha256: createHash('sha256').update(bytes).digest('hex') }));
      const requested = requestReview(io, { pr: pr.number, head, scope: 'security-4', actor: 'REVIEW-LOOP', via: 'review-loop' });
      const recorded = recordReviewResult(io, { pr: pr.number, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'fail', must: [pr.number === 60101 ? 'add edge-case assertion' : 'remove raw secret'], securityFindings: pr.number === 60101 ? [] : ['secret-leak: raw token written to stderr'] });
      if (!requested.ok || !recorded.ok) return { ok: false, diff: `review ledger write failed for ${pr.number}` };
    }
    const hold = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: r => acceptReviewRecord(r).ok, carries: () => ({ same: false, unmeasured: false, reason: 'different-head' }) });
    const landed: number[] = [];
    const cards: string[] = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-08T10:05:00Z'), stateRoot: root, mode: 'live', slots: 4, org: { path: org },
      listPrs: async () => prs,
      prNow: async n => { const pr = prs.find(p => p.number === n); return pr ? { ...pr, state: landed.includes(n) ? 'MERGED' : 'OPEN' } : null; },
      receipt: (n, h) => ({ dir: join(root, `receipt-${n}`), head: h, host: 'simhost', focused: ['src/x.test.ts'], rawDir: '', focusedExit: 0 }),
      olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
      terra: (n, h) => readTerraReview(reviewDir, n, h),
      reviewHold: (pr, receipt) => hold.admission(pr, receipt?.dir ?? null, null),
      staleRevert: () => ({ ok: true }),
      land: async pr => { landed.push(pr.number); return { rc: 0, text: '' }; },
      post: (_to, body) => { cards.push(body); }, record: () => {}, synthetic: true,
    };
    const result = await tickLand(deps);
    const ledger = readLedger(root);
    ctx.recorder.event('review-waiver-integration:observed', { decisions: result.decisions, landed, ledger, cards });
    const security = result.decisions.find(d => d.pr === 60103);
    if (security?.action !== 'refuse' || security.cls !== 'security-finding' || landed.includes(60103) || !ledger.some(r => r.pr === 60103 && r.event === 'decision' && r.action === 'refuse' && r.cls === 'security-finding')) return { ok: false, diff: 'security-4 finding was not blocked' };
    const functional = result.decisions.find(d => d.pr === 60101);
    if (functional?.action !== 'land' || !functional.why.includes('non-blocking · must 1 → FU') || !landed.includes(60101) || !ledger.some(r => r.pr === 60101 && r.event === 'landed')) return { ok: false, diff: 'non-security must was not waived and landed' };
    return { ok: true };
  },
}];
