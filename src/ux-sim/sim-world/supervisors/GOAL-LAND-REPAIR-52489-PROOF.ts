// The fleet scene exercises the retained assertions; the landing tick uses simulated external receipts.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as fleet } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52489-PROOF',
  title: 'The repaired fleet scene and same-head landing decision',
  async run(ctx) {
    const scene = fleet.find(s => s.id === 'GOAL-CUT-BODY-GOES-ON-PROOF');
    if (!scene) return { ok: false, reason: 'Missing fleet scene', diff: '' };
    const result = await scene.run(ctx);
    if (!result.ok) return result;

    const head = 'b'.repeat(40); // Fixture head; this is not a live landing receipt.
    const pr: PrInfo = { number: 52489, head, title: 'Fleet scene conflict repair', author: 'fixture', state: 'OPEN', base: 'main', draft: false,
      files: ['src/ux-sim/sim-world/fleet/GOAL-CUT-BODY-GOES-ON-PROOF.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/ux-sim/sim-world/fleet/GOAL-CUT-BODY-GOES-ON-PROOF.test.ts'] };
    for (const row of [{ name: 'green', reviewFail: 0, action: 'land', cls: undefined },
      { name: 'fail', reviewFail: 1, action: 'refuse', cls: 'baseline-failing-focused' }] as const) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-27T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 52489 && wanted === head ? receipt : null,
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: row.reviewFail }), security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions[0];
      if (tick.error || decision?.action !== row.action || decision?.cls !== row.cls) {
        return { ok: false, reason: 'Unexpected landing decision', diff: JSON.stringify({ row: row.name, decision, error: tick.error }) };
      }
      ctx.recorder.event('land.repair.52489', { case: row.name, action: decision.action });
    }
    return { ok: true };
  },
}];
