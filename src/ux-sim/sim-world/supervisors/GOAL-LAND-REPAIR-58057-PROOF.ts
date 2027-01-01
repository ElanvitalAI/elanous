import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as poolScenarios } from './finding-repair-pool-assign-picks-busy-hand.js';

const existingTests = [
  'src/ux-sim/sim-world/supervisors/finding-repair-pool-assign-picks-busy-hand.test.ts',
  'src/ux-sim/sim-world/supervisors/pool-assign-picks-busy-hand.test.ts',
];
async function git(args: string[]): Promise<string> {
  const child = Bun.spawn(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`git ${args[0]} failed: ${err}`);
  return out;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58057-PROOF',
  title: 'POOL safeguards and reviewed landing of the repaired head',
  async run(ctx) {
    const scene = poolScenarios.find(s => s.id === 'FINDING-REPAIR-POOL-ASSIGN-PICKS-BUSY-HAND');
    assert.ok(scene);
    const outcome = await scene.run(ctx);
    if (!outcome.ok) return outcome;
    // The history of the old pull request is not asked for: a landing squashes it, so main never holds that commit.
    const head = (await git(['rev-parse', 'HEAD'])).trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const pr: PrInfo = { number: 58057, head, base: 'main', draft: false, state: 'OPEN', title: 'POOL assignment repair', author: 'fixture', files: ['src/seat/seat-assign.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: existingTests };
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
        reviewHold: (candidate) => { assert.equal(candidate.head, head); return reviewAdmission(facts, policy); },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {} };
      const result = await tickLand(deps);
      assert.equal(result.error, undefined);
      assert.ok(reads.includes(`58057:${head}`));
      const decision = result.decisions.find(row => row.pr === pr.number);
      assert.equal(decision?.action, verdict === 'fail' ? 'refuse' : 'land', verdict);
      if (verdict === 'fail') assert.equal(decision?.cls, 'review-must-fix');
      ctx.recorder.event('landing.review', { head, verdict, action: decision?.action });
    }
    return { ok: true };
  },
}];
