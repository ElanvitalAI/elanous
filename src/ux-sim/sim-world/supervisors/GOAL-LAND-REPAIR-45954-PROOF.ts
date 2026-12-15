import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45954-PROOF',
  title: 'The landing tick requires a green receipt for the repaired design-output head',
  async run(ctx) {
    const oldHead = '741f6724717ac2b4d0b823fb24311e32bba34598';
    const head = 'db8e7043d0d799dcc25282b7a722d5bf1574980c';
    const pr: PrInfo = { number: 45954, head, title: 'Show design output previews', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: ['apps/pwa/src/components/editor/WeavePlayPanel.tsx'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['apps/pwa/src/components/editor/weave-play-model.test.ts'] };
    const cases = [
      { name: 'missing', stored: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', stored: { ...receipt, head: oldHead }, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', stored: receipt, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', stored: receipt, fail: 0, action: 'land', cls: undefined },
    ];
    for (const fixture of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-13T00:00:00Z'),
        stateRoot: join(ctx.universeRoot, fixture.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && fixture.stored?.head === wanted ? fixture.stored : null,
        olderReceiptHead: () => fixture.stored?.head === oldHead ? oldHead : null,
        focused: () => ({ pass: 22, fail: fixture.fail }),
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
