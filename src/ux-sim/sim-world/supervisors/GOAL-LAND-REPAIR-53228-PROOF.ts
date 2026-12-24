import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as rail } from './rail-wider-request-wins.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53228-PROOF',
  title: 'The rail trigger survives the merge and landing requires a green receipt for the current head',
  async run(ctx) {
    const behaviour = await rail[0]!.run(ctx);
    if (!behaviour.ok) return behaviour;

    const oldHead = '35463443159afc31231e030cce61927aa6a10684';
    const repairedHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 53228, head: repairedHead, base: 'main', state: 'OPEN', draft: false,
      title: 'Rail wider request wins', author: 'fixture', files: ['src/loops/trigger-conditions.ts'] };
    let receiptHead = oldHead;
    let red = false;
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T18:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, head) => number === 53228 && head === receiptHead ? {
        head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['trigger-conditions-sim.test.ts'],
        ...(red ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, head) => number === 53228 && head !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = repairedHead;
    red = true;
    const failed = (await tickLand(deps)).decisions[0];
    red = false;
    const ready = (await tickLand(deps)).decisions[0];
    ctx.recorder.event('land.repair.53228', { stale: stale?.cls, red: failed?.cls, action: ready?.action, head: ready?.head });
    return stale?.cls === 'stale-head' && failed?.cls === 'pregate-red' && ready?.action === 'land' && ready.head === repairedHead
      ? { ok: true } : { ok: false, diff: JSON.stringify({ stale, failed, ready }) };
  },
}];
