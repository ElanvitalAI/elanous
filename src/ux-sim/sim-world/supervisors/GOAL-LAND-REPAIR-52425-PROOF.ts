import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as floorScenes } from './FLEET-PR-GOAL-FLOOR.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52425-PROOF',
  title: 'Goal floor survives the merge and landing requires a green receipt for the repaired head',
  async run(ctx) {
    const floor = await floorScenes[0]!.run(ctx);
    if (!floor.ok) return floor;
    const oldHead = 'f19c5799e7ae6366dce1c1d129aa8767553d527c';
    const newHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 52425, head: newHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Type goal floor stubs', author: 'fixture', files: ['src/ux-sim/sim-world/supervisors/FLEET-PR-GOAL-FLOOR.ts'] };
    let receiptHead = oldHead;
    let red = false;
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T12:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, head) => number === 52425 && head === receiptHead ? {
        head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['goal-floor.test.ts'],
        ...(red ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, head) => number === 52425 && head !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = newHead;
    red = true;
    const failed = (await tickLand(deps)).decisions[0];
    red = false;
    const ready = (await tickLand(deps)).decisions[0];
    const actual = [stale?.cls, failed?.cls, ready?.action, ready?.head];
    ctx.recorder.event('land.repair.52425', { actual });
    return stale?.cls === 'stale-head' && failed?.cls === 'pregate-red' && ready?.action === 'land' && ready.head === newHead
      ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
