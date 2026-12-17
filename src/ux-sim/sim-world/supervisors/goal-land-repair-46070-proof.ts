import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46070-PROOF',
  title: 'The landing tick accepts same-head green evidence for the cross-journey PR',
  async run(ctx) {
    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const focusedFile = 'src/ux-sim/sim-world/graph/cross-journey-sim-abc.test.ts';
    const pr: PrInfo = {
      number: 46070, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Verify popup, company, and new-PC journeys in SimKit', author: 'fixture', files: [focusedFile],
    };
    const receipt: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: [focusedFile],
    };
    const cases = [
      { name: 'missing', receipt: null, olderHead: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, olderHead: oldHead, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', receipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'green', receipt, olderHead: null, fail: 0, action: 'land', cls: null },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-14T00:00:00Z'),
        stateRoot: ctx.universeRoot, mode: 'live', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => row.receipt, olderReceiptHead: () => row.olderHead,
        focused: () => ({ pass: 1, fail: row.fail }), security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions.find(candidate => candidate.pr === 46070);
      const observed = { name: row.name, action: decision?.action, cls: decision?.cls ?? null };
      ctx.recorder.event('land.repair.admission', observed);
      if (observed.action !== row.action || observed.cls !== row.cls) {
        return { ok: false, reason: 'Unexpected landing decision for the receipt', diff: JSON.stringify(observed) };
      }
    }
    return { ok: true };
  },
}];
