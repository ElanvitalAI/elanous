import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54911-PROOF',
  title: 'ELS shortcuts survive the merge and the repaired head requires a clear review',
  async run(ctx) {
    const files = ['src/els/key-bindings.test.ts', 'src/els/right-panel-attach.test.ts', 'src/cli/els-ui-lint.test.ts'];
    const child = Bun.spawn(['bun', 'test', ...files], { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) return { ok: false, reason: 'ELS behavior tests failed', diff: `${out}\n${err}` };
    const git = Bun.spawn(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    const [headText, gitError, gitExit] = await Promise.all([new Response(git.stdout).text(), new Response(git.stderr).text(), git.exited]);
    if (gitExit !== 0) return { ok: false, reason: 'Cannot read the current head', diff: gitError };
    const head = headText.trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const pr: PrInfo = { number: 54911, head, base: 'main', draft: false, state: 'OPEN', title: 'ELS simulation key', author: 'fixture', files: ['src/cli/els-cli.test.ts', 'src/els/key-bindings.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: files };
    const policy = loadReviewHoldPolicy();
    for (const verdict of ['pass', 'fail'] as const) {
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
        land: async () => { throw new Error('Dry simulation must not land'); }, post: () => {}, record: () => {} };
      const result = await tickLand(deps);
      assert.equal(result.error, undefined);
      assert.ok(reads.includes(`54911:${head}`));
      const decision = result.decisions.find(row => row.pr === 54911);
      assert.equal(decision?.action, verdict === 'fail' ? 'refuse' : 'land');
      if (verdict === 'fail') assert.equal(decision?.cls, 'review-must-fix');
      ctx.recorder.event('landing.review.54911', { head, verdict, action: decision?.action });
    }
    return { ok: true };
  },
}];
