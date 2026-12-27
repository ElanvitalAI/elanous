import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { simWorldScenarios as memory } from '../memory/bot-memory-stays-with-its-bot-rest-c4.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59357-PROOF',
  title: 'Repaired bot memory assertions and reviewed landing',
  async run(ctx) {
    const source = readFileSync('src/ux-sim/sim-world/memory/bot-memory-stays-with-its-bot-rest-c4.ts', 'utf8');
    assert.ok(source.includes('"notes":[],"omitted":{"count":0,"reasons":{"expired":0,"private":0,"unreadable":0}},"exclusions":[]'));
    assert.ok(source.includes("if (code !== 'ENOTDIR')"));
    assert.ok(source.includes('if (!previous.ok)'));
    const result = await memory[0]!.run(ctx);
    assert.deepEqual(result, { ok: true });
    const git = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(git.exitCode, 0, git.stderr.toString());
    const head = git.stdout.toString().trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const base = Bun.spawnSync(['git', 'merge-base', head, 'origin/main'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(base.exitCode, 0, base.stderr.toString());
    const merge = Bun.spawnSync(['git', 'merge-tree', base.stdout.toString().trim(), head, 'origin/main'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(merge.exitCode, 0, merge.stderr.toString());
    assert.ok(!merge.stdout.toString().includes('<<<<<<< '), 'merge has conflicts');
    const pr: PrInfo = { number: 59357, head, base: 'main', draft: false, state: 'OPEN', title: 'Bot memory repair', author: 'fixture', files: ['src/ux-sim/sim-world/memory/bot-memory-stays-with-its-bot-rest-c4.ts'] };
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
      assert.ok(reads.includes(`59357:${head}`));
      const decision = land.decisions.find(row => row.pr === 59357);
      assert.equal(decision?.action, verdict === 'fail' ? 'refuse' : 'land');
      if (verdict === 'fail') assert.equal(decision?.cls, 'review-must-fix');
    }
    return { ok: true };
  },
}];
