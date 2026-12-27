// Simulated landing receipts do not establish a live pregate result.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as casingScenarios } from './goal-main-types-e199dd08ccad-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57491-PROOF',
  title: 'The review scene resolves on main and landing requires a green receipt for the current head',
  async run(ctx) {
    const casing = casingScenarios.find(scene => scene.id === 'GOAL-MAIN-TYPES-E199DD08CCAD-PROOF');
    if (!casing) return simWorldFailure('missing-casing-scene', 'The merged casing proof was not found');
    const result = await casing.run(ctx);
    if (!result.ok) return result;

    const head = 'bce2db3e3b7f5c02bb322fa593fef66a6bf70524';
    const oldHead = '0bbf9457e053a73f47f83aa544336836d4117de8';
    const pr: PrInfo = { number: 57491, head, title: 'repair review scene import', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/ux-sim/sim-world/supervisors/TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.sim.test.ts'] };
    const green: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/ux-sim/sim-world/supervisors/TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.sim.test.ts'] };
    const cases: ReadonlyArray<{ name: string; receipt: Receipt | null; old: string | null; pass: number; fail: number; action: string; cls: string | undefined }> = [
      { name: 'green', receipt: green, old: null, pass: 1, fail: 0, action: 'land', cls: undefined },
      { name: 'missing', receipt: null, old: null, pass: 1, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, old: oldHead, pass: 1, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'focused-red', receipt: { ...green, red: { failed: [{ name: 'focused', exit: 1 }] } }, old: null, pass: 0, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'conflict', receipt: { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, old: null, pass: 1, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'new-main-red', receipt: green, old: null, pass: 0, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
      { name: 'empty-focused', receipt: green, old: null, pass: 0, fail: 0, action: 'refuse', cls: 'baseline-failing-focused' },
    ];
    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T00:00:00Z'), stateRoot: join(ctx.universeRoot, row.name), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === 57491 && row.receipt?.head === wanted ? row.receipt : null,
        olderReceiptHead: () => row.old, focused: () => ({ pass: row.pass, fail: row.fail }), security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions[0];
      if (tick.error || tick.decisions.length !== 1 || decision?.head !== head || decision.action !== row.action || decision.cls !== row.cls) {
        return simWorldFailure(JSON.stringify({ case: row.name, decision, error: tick.error }), 'landing-decision');
      }
      ctx.recorder.event('land.repair.57491', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
