import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as rebuilt } from './REBUILD-PR-51757-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// The receipt and review are fixtures; a real same-head receipt must still be supplied by pregate.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51757-PROOF',
  title: 'The rebuilt replan graph and same-head landing decision work together',
  async run(ctx) {
    const replan = await rebuilt[0]!.run(ctx);
    if (!replan.ok) return replan;
    try {
      const head = 'a'.repeat(40);
      const oldHead = 'b'.repeat(40);
      const pr: PrInfo = { number: 51757, head, title: 'GOAL-REPLAN repair', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/land-graph/goal-flow/index.ts'] };
      const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/ux-sim/sim-world/land/goal-replan.test.ts'] };
      const seen: string[] = [];
      const deps = (sameHead: boolean): LandDeps => ({
        now: () => new Date('2026-12-28T00:00:00Z'), stateRoot: join(ctx.universeRoot, sameHead ? 'land-51757-current' : 'land-51757-stale'),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => sameHead && number === 51757 && wanted === head ? receipt : null,
        olderReceiptHead: () => sameHead ? null : oldHead,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        reviewHold: p => { seen.push(p.head); return { admit: true, via: 'clear', why: 'fixture review' }; },
        land: async () => { throw new Error('dry run must not land'); }, post: () => {}, record: () => {},
      });
      const stale = await tickLand(deps(false));
      assert.equal(stale.error, undefined);
      assert.notEqual(stale.decisions[0]?.action, 'land');
      seen.length = 0;
      const current = await tickLand(deps(true));
      assert.equal(current.error, undefined);
      assert.equal(current.decisions[0]?.action, 'land');
      assert.ok(seen.length > 0);
      assert.ok(seen.every(reviewed => reviewed === head));
      ctx.recorder.event('land-repair-51757', { stale: stale.decisions[0]?.action, current: current.decisions[0]?.action, reviewedHead: seen[0] });
      return { ok: true };
    } catch (err) {
      return { ok: false, diff: String(err) };
    }
  },
}];
