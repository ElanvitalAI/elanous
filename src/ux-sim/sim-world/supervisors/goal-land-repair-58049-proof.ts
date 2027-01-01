import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { simWorldScenarios as followUp } from './clash-follow-up-on-the-server.js';
import { simWorldScenarios as drafts } from '../desktop/chat-drafts-edit-redraws-cards-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58049-PROOF',
  title: 'Both repaired scenes and the reviewed landing head survive the merge',
  async run(ctx) {
    // The history of the old pull request is not asked for: a landing squashes it, so main never holds that commit.
    assert.deepEqual(await followUp[0]!.run(ctx), { ok: true });
    assert.deepEqual(await drafts[0]!.run(ctx), { ok: true });
    const git = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(git.exitCode, 0, git.stderr.toString());
    const head = git.stdout.toString().trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const pr: PrInfo = { number: 58049, head, base: 'main', draft: false, state: 'OPEN', title: 'Drafts and clash repair', author: 'fixture', files: ['src/ux-sim/sim-world/supervisors/clash-follow-up-on-the-server.ts', 'src/ux-sim/sim-world/desktop/chat-drafts-edit-redraws-cards-rest-remaining.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: pr.files };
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
      const land = await tickLand(deps);
      assert.equal(land.error, undefined);
      assert.ok(reads.includes(`58049:${head}`));
      const decision = land.decisions.find(row => row.pr === 58049);
      assert.equal(decision?.action, verdict === 'fail' ? 'refuse' : 'land');
      if (verdict === 'fail') assert.equal(decision?.cls, 'review-must-fix');
    }
    return { ok: true };
  },
}];
