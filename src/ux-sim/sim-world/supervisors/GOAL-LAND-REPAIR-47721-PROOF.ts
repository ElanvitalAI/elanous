import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47721-PROOF',
  title: 'The landing tick requires a green receipt for the repaired message store head',
  async run(ctx) {
    const oldHead = 'c0792295da15d0a410f95e42711088d797045760';
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 47721, head, title: 'Message store split', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: ['src/msg/msg-store.ts', 'src/msg/msg-address.ts', 'src/msg/msg-validation.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/msg/msg-address.test.ts'] };
    const cases = [
      { name: 'missing', stored: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'conflict', stored: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } },
        fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'stale', stored: { ...receipt, head: oldHead }, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', stored: receipt, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', stored: receipt, fail: 0, action: 'land', cls: undefined },
    ];
    for (const fixture of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-19T00:00:00Z'),
        stateRoot: join(ctx.universeRoot, fixture.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && fixture.stored?.head === wanted ? fixture.stored : null,
        olderReceiptHead: () => fixture.stored?.head === oldHead ? oldHead : null,
        focused: () => ({ pass: 1, fail: fixture.fail }),
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.action !== fixture.action || decision?.cls !== fixture.cls) {
        return { ok: false, diff: JSON.stringify({ case: fixture.name, decision, error: result.error }) };
      }
      ctx.recorder.event('land.repair.admission', { case: fixture.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
