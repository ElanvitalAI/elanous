// Simulated receipts exercise landing decisions; they do not attest to a real pregate run.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as fallback } from '../fleet/promise-kept-weave-edge-fallback.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59324-PROOF',
  title: 'Reviewed fallback repair and same-head landing admission',
  async run(ctx) {
    const files = ['src/graph-runner/runner.ts', 'src/graph-runner/runner-routing.ts', 'src/graph-runner/runner-types.ts'];
    for (const file of files) assert.doesNotMatch(ctx.readProduct(file), /^(?:<{7} |={7}$|>{7} )/m, `unresolved conflict in ${file}`);
    const runner = ctx.readProduct(files[0]!);
    const digest = createHash('sha256').update(runner).digest('hex');
    const review = ctx.readProduct('.rules/reviews/capsule%2Fkept-fdf052e8-94a.md');
    assert.ok(review.includes(`src/graph-runner/runner.ts@sha256:${digest}`), 'branch review must match the changed canonical source');
    assert.ok(review.includes('.rules/30-harness/testing-gates.md'), 'review must identify the affected rule');
    const routing = await fallback[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'routing') });
    if (!routing.ok) return routing;

    const head = 'a'.repeat(40);
    const oldHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 59324, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair fallback routing', author: 'fixture', files };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['runner-routing-fallback.test.ts'] };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'ratchet-red', receipt: { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 59324 && wanted === head ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 4, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(item => item.pr === 59324);
      assert.equal(result.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === 59324 && wanted === head), row.name);
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.59324', { case: row.name, action: decision?.action, cls: decision?.cls ?? null });
    }
    return { ok: true };
  },
}];
