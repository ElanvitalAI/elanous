// Exercise both merged behaviours, then the real land tick with synthetic receipts.
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as seatScenes } from './goal-seat-reasoning-level-per-seat-proof.js';
import { simWorldScenarios as roomScenes } from './HOST-ROOM-HEALS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52115-PROOF',
  title: 'Merged seat and host-room behaviours survive while landing requires same-head green evidence',
  async run(ctx) {
    for (const scene of [seatScenes[0]!, roomScenes[0]!]) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    const oldHead = 'a93f749f07960000000000000000000000000000';
    const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const pr: PrInfo = { number: 52115, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Prove seat reasoning through the real REPL', author: 'fixture',
      files: ['src/ux-sim/sim-world/supervisors/goal-seat-reasoning-level-per-seat-proof.ts'] };
    let receiptHead = oldHead;
    let red = false;
    let landCalls = 0;
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T12:00:00Z'), stateRoot: ctx.universeRoot, mode: 'live', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, candidateHead) => number === 52115 && candidateHead === receiptHead ? {
        head: candidateHead, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['seat.test.ts'],
        ...(red ? { red: { failed: [{ name: 'ratchet', exit: 1 }] } } : {}),
      } : null,
      olderReceiptHead: (number, candidateHead) => number === 52115 && candidateHead !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { landCalls++; return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const stale = (await tickLand(deps)).decisions[0];
    const callsAfterStale = landCalls;
    receiptHead = head;
    red = true;
    const failed = (await tickLand(deps)).decisions[0];
    const callsAfterRed = landCalls;
    red = false;
    const ready = (await tickLand(deps)).decisions[0];
    const actual = [stale?.cls, callsAfterStale, failed?.cls, callsAfterRed, ready?.action, ready?.head, landCalls];
    ctx.recorder.event('land.repair.52115', { actual });
    return stale?.cls === 'stale-head' && callsAfterStale === 0 && failed?.cls === 'pregate-red' && callsAfterRed === 0
      && ready?.action === 'land' && ready.head === head && landCalls === 1
      ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
