import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const originalHead = 'e767a434794133546a9d36107d834c2b720a9830';
const existingTests = ['src/ux-sim/sim-world/supervisors/GOAL-GUARDIAN-DR-REPAIR-DOORS-PROOF.test.ts'];
async function git(args: string[]): Promise<string> {
  const child = Bun.spawn(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`git ${args[0]} failed: ${err}`);
  return out;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58383-PROOF',
  title: 'Guardian assertions survive the main merge and landing review',
  async run(ctx) {
    await git(['merge-base', '--is-ancestor', originalHead, 'HEAD']);
    await git(['merge-base', '--is-ancestor', '92fe5e9643bae342dc9e92d72ee54ae7fa652e19', 'HEAD']);
    const test = Bun.spawn(['bun', 'test', ...existingTests], { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(test.stdout).text(), new Response(test.stderr).text(), test.exited]);
    assert.equal(code, 0, `guardian scene failed: ${out} ${err}`);
    // E1: compare only the original PR's test files against its original head, including uncommitted changes.
    const diff = await git(['diff', '--no-ext-diff', '--unified=0', originalHead, '--', ...existingTests]);
    const removed = diff.split('\n').filter(line => /^-(?!-).*\b(?:expect\s*\(|assert(?:\.\w+)?\s*\()/.test(line));
    assert.deepEqual(removed, [], 'existing assertion lines must remain unchanged');
    const mainDiff = await git(['diff', '--no-ext-diff', '--unified=0', '92fe5e9643bae342dc9e92d72ee54ae7fa652e19', '--', ...existingTests]);
    assert.deepEqual(mainDiff.split('\n').filter(line => /^-(?!-).*\b(?:expect\s*\(|assert(?:\.\w+)?\s*\()/.test(line)), [], 'main assertion lines must remain unchanged');
    const head = (await git(['rev-parse', 'HEAD'])).trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const pr: PrInfo = { number: 58383, head, base: 'main', draft: false, state: 'OPEN', title: 'Guardian repair proof', author: 'fixture', files: existingTests };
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
      assert.ok(reads.includes(`58383:${head}`));
      const decision = result.decisions.find(row => row.pr === pr.number);
      assert.equal(decision?.action, verdict === 'fail' ? 'refuse' : 'land', verdict);
      if (verdict === 'fail') assert.equal(decision?.cls, 'review-must-fix');
      ctx.recorder.event('landing.review', { head, verdict, action: decision?.action });
    }
    return { ok: true };
  },
}];
