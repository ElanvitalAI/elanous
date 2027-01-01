import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as shellScenarios } from '../desktop/win-shell-adapter.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53618-PROOF',
  title: 'Shell adapter scenes and same-head landing admission',
  async run(ctx) {
    for (const id of ['WIN-SHELL-ADAPTER', 'WIN-SHELL-ADAPTER-EDGES']) {
      const scenario = shellScenarios.find(item => item.id === id);
      assert.ok(scenario, `Missing desktop scene ${id}`);
      const result = await scenario.run(ctx);
      assert.equal(result.ok, true, `${id}: ${JSON.stringify(result)}`);
    }

    // Synthetic receipts exercise the real landing decision, not a live pregate.
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 53618, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair for WIN-SHELL-ADAPTER', author: 'fixture',
      files: ['src/ux-sim/sim-world/desktop/win-shell-adapter.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/ux-sim/sim-world/desktop/win-shell-adapter.sim.test.ts'], focusedExit: 0 };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: string; cls?: string }> = [
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'changed-tsc', receipt: { ...green, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receipt: null, older: 'b'.repeat(40), action: 'refuse', cls: 'stale-head' },
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'green', receipt: green, older: null, action: 'land' },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return number === 53618 && wanted === head ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry simulation must not land a PR'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(item => item.pr === 53618);
      assert.equal(result.error, undefined, row.name);
      assert.ok(reads.some(([number, wanted]) => number === 53618 && wanted === head), row.name);
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.53618', { case: row.name, action: decision.action, cls: decision.cls ?? null });
    }
    return { ok: true };
  },
}];
