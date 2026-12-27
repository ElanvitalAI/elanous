import assert from 'node:assert/strict';
import { join } from 'node:path';
import { reconcileMergedLandRepairCells } from '../../../../scripts/release-loop/repair-pr-landed.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51998-PROOF',
  title: 'Repair reconciliation and same-head landing admission',
  async run(ctx) {
    const writes: Array<{ id: string; evidence: string }> = [];
    const reconciled = await reconcileMergedLandRepairCells({
      board: () => ({ version: '0.4.25', items: [
        { id: 'LAND-REPAIR-111', status: 'yellow' },
        { id: 'LAND-REPAIR-222', status: 'yellow' },
      ] }),
      prStatus: pr => pr === 111 ? { state: 'MERGED' } : null,
      markDone: (_version, id, evidence) => { writes.push({ id, evidence }); },
    });
    assert.deepEqual(writes, [{ id: 'LAND-REPAIR-111', evidence: 'pr:111\nmerged:#111' }]);
    assert.deepEqual(reconciled.outcomes.map(({ id, state, action }) => ({ id, state, action })), [
      { id: 'LAND-REPAIR-111', state: 'done', action: 'closed' },
      { id: 'LAND-REPAIR-222', state: 'unknown', action: 'unchanged' },
    ]);

    // These are simulated receipts, not a claim about the external pregate service.
    const head = 'a'.repeat(40);
    const oldHead = 'b'.repeat(40);
    const pr: PrInfo = { number: 51998, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair reconciliation', author: 'fixture', files: ['scripts/release-loop/repair-pr-landed.test.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['scripts/release-loop/repair-pr-landed.test.ts'] };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls: string | undefined }> = [
      { name: 'green', receipt: green, older: null, action: 'land', cls: undefined },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 51998 && row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === 51998);
      assert.equal(result.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === 51998 && wanted === head));
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.51998', { case: row.name, action: decision?.action, cls: decision?.cls ?? null });
    }
    return { ok: true };
  },
}];
