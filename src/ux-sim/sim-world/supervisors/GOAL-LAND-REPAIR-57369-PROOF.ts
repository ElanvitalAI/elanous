import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as l2bScenarios } from '../elan-organ/subagent-verb-make-l2b.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57369-PROOF',
  title: 'L2b scene and same-head landing admission after the PR repair',
  async run(ctx) {
    // Exercise the repaired scene through its product driver; the receipt service below is synthetic.
    const l2b = await l2bScenarios[0]!.run(ctx);
    assert.equal(l2b.ok, true, JSON.stringify(l2b));

    const head = 'a'.repeat(40);
    const oldHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 57369, head, base: 'main', draft: false, state: 'OPEN',
      title: 'L2b subagent simulation', author: 'fixture', files: ['src/ux-sim/sim-world/elan-organ/subagent-verb-make-l2b.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['test/land-repair-57369-proof.test.ts'] };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'changed-tsc', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 57369 && wanted === head ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === 57369);
      assert.equal(result.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === 57369 && wanted === head));
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.57369', { case: row.name, action: decision?.action, cls: decision?.cls ?? null });
    }
    return { ok: true };
  },
}];
