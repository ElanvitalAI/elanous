import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59086-PROOF',
  title: 'Graph wizard inventories merge and reviewed landing',
  async run(ctx) {
    const prior = Bun.spawnSync(['git', 'show', '3840c8e85d0c:src/graph-wizard/unit-inventory.test.ts'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(prior.exitCode, 0, prior.stderr.toString());
    const assertions = prior.stdout.toString().split('\n').filter(line => line.trim().startsWith('expect('));
    assert.ok(assertions.length > 0);
    const current = readFileSync('src/graph-wizard/unit-inventory.test.ts', 'utf8');
    for (const assertion of assertions) assert.ok(current.includes(assertion), `Missing assertion: ${assertion}`);
    const tests = Bun.spawnSync(['bun', 'test', 'src/graph-wizard/unit-inventory.test.ts', 'src/graph-wizard/generate-variant.test.ts'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(tests.exitCode, 0, tests.stderr.toString());
    for (const ref of ['3840c8e85d0c']) {
      const ancestor = Bun.spawnSync(['git', 'merge-base', '--is-ancestor', ref, 'HEAD'], { stderr: 'pipe' });
      assert.equal(ancestor.exitCode, 0, ancestor.stderr.toString());
    }
    const git = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(git.exitCode, 0, git.stderr.toString());
    const head = git.stdout.toString().trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const base = Bun.spawnSync(['git', 'merge-base', head, 'origin/main'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(base.exitCode, 0, base.stderr.toString());
    const merge = Bun.spawnSync(['git', 'merge-tree', base.stdout.toString().trim(), head, 'origin/main'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(merge.exitCode, 0, merge.stderr.toString());
    assert.ok(!merge.stdout.toString().includes('<<<<<<< '), 'merge has conflicts');
    const pr: PrInfo = { number: 59086, head, base: 'main', draft: false, state: 'OPEN', title: 'Graph wizard repair', author: 'fixture', files: ['src/graph-wizard/generate.ts'] };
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
      assert.ok(reads.includes(`59086:${head}`));
      const decision = land.decisions.find(row => row.pr === 59086);
      assert.equal(decision?.action, verdict === 'fail' ? 'refuse' : 'land');
      if (verdict === 'fail') assert.equal(decision?.cls, 'review-must-fix');
    }
    return { ok: true };
  },
}];
