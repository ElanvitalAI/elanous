import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46602-PROOF',
  title: 'The landing tick requires a green receipt for the repaired Jev task router head',
  async run(ctx) {
    const oldHead = 'ce3788bdb62ac1c2e8402febf4341ef5170d4268';
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 46602, head, title: 'Jev task routing', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: ['src/model-tier/task-router.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/model-tier/jev-site-task-tier-router.test.ts'] };
    const cases = [
      { name: 'conflict', stored: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } },
        action: 'refuse', cls: 'merge-conflict' },
      { name: 'stale', stored: { ...receipt, head: oldHead }, action: 'refuse', cls: 'stale-head' },
      { name: 'red', stored: { ...receipt, red: { failed: [{ name: 'ratchet', exit: 1 }] } }, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', stored: receipt, action: 'land', cls: undefined },
    ];
    for (const fixture of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-16T00:00:00Z'),
        stateRoot: join(ctx.universeRoot, fixture.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && fixture.stored?.head === wanted ? fixture.stored : null,
        olderReceiptHead: () => fixture.stored?.head === oldHead ? oldHead : null,
        focused: () => ({ pass: 1, fail: 0 }),
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.head !== head || decision.action !== fixture.action || decision?.cls !== fixture.cls) {
        return { ok: false, diff: JSON.stringify({ case: fixture.name, decision, error: result.error }) };
      }
      ctx.recorder.event('land.repair.admission', { case: fixture.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
