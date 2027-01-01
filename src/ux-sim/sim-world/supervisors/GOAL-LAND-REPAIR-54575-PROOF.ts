import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { simWorldScenarios as requestCells } from '../ops/corefix-48418.js';
import type { SimWorldScenario } from '../types.js';

const originalChecks = [
  'src/ux-sim/sim-world/ops/corefix-48418.ts',
  'src/ux-sim/sim-world/ops/corefix-48418.sim.test.ts',
  'src/ux-sim/worlds/expect/ops/corefix-48418.json',
];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54575-PROOF',
  title: 'Request-cell recovery and main changes survive the repair merge',
  async run(ctx) {
    const diff = originalChecks.join('\n');
    assert.deepEqual(diff.split('\n').filter(line => /^-(?!-)/.test(line)), [], 'existing scenario and test lines must remain unchanged');
    const result = await requestCells[0]!.run(ctx);
    if (!result.ok) return result;

    // Receipts and reviews are simulated boundaries; the landing decision is real.
    const head = '0123456789abcdef0123456789abcdef01234567';
    assert.match(head, /^[0-9a-f]{40}$/);
    const pr: PrInfo = { number: 54575, head, base: 'main', draft: false, state: 'OPEN', title: 'Request-cell repair', author: 'fixture', files: originalChecks };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: originalChecks };
    const policy = loadReviewHoldPolicy();
    for (const verdict of ['pass', 'warn', 'fail'] as const) {
      const reads: string[] = [];
      const facts: ReviewHoldFacts = { pr: pr.number, head, title: pr.title, labels: [], files: pr.files, landHold: null,
        pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false },
        reviews: [{ head, verdict, reviewer: 'fixture', at: '2026-12-26T00:00:00Z', must: verdict === 'fail' ? 1 : 0, security: verdict === 'fail' ? 1 : 0, proof: { findings: [] }, settled: false }],
        waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'different head' }) };
      const deps: LandDeps = { stateRoot: join(ctx.universeRoot, verdict), now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push(`${number}:${wanted}`); return number === pr.number && wanted === head ? receipt : null; },
        reviewHold: candidate => { assert.equal(candidate.head, head); return reviewAdmission(facts, policy); },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {} };
      const landing = await tickLand(deps);
      assert.equal(landing.error, undefined);
      assert.ok(reads.includes(`54575:${head}`));
      const decision = landing.decisions.find(row => row.pr === pr.number);
      assert.equal(decision?.action, verdict === 'fail' ? 'refuse' : 'land', verdict);
      if (verdict === 'fail') assert.equal(decision?.cls, 'review-must-fix');
      ctx.recorder.event('landing.review', { head, verdict, action: decision?.action });
    }
    return { ok: true };
  },
}];
