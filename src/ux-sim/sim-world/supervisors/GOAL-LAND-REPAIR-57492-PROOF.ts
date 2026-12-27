// The receipts below are fixtures for the landing decision; they are not live pregate evidence.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as onboarding } from '../desktop/onboard-elevate-wsl.js';
import { simWorldScenarios as screenRepair } from '../desktop/rtcu-chat-voice-screen-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57492-PROOF',
  title: 'Desktop repair scenes pass and landing requires a same-head green receipt',
  async run(ctx) {
    for (const scene of [...onboarding, ...screenRepair]) {
      const result = await scene.run(ctx);
      if (!result.ok) return simWorldFailure(`${scene.id}: ${result.reason ?? result.diff ?? 'failed'}`, 'desktop scene failed');
    }
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 57492, head, title: 'Repair desktop fixtures', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: ['src/ux-sim/sim-world/desktop/onboard-elevate-wsl.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/ux-sim/sim-world/desktop/onboard-elevate-wsl.sim.test.ts'] };
    const cases = [
      { name: 'green', receipt: green, old: null, fail: 0, action: 'land', cls: undefined },
      { name: 'missing', receipt: null, old: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, old: 'b'.repeat(40), fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } }, old: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'focused-red', receipt: green, old: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 57492 && row.receipt?.head === wanted ? row.receipt : null,
        olderReceiptHead: () => row.old, focused: () => ({ pass: 1, fail: row.fail }),
        security: () => [], land: async () => { throw new Error('Dry tick must not land'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || result.decisions.length !== 1 || decision?.action !== row.action || decision?.cls !== row.cls)
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: result.error }), 'unexpected landing decision');
      ctx.recorder.event('land.repair.57492', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
