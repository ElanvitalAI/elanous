import { equal } from 'node:assert/strict';
import { join } from 'node:path';
import { repairOffClassDecision, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58890-PROOF',
  title: 'PR #58890 clears content-vanished with a repaired head and lands on a green same-head receipt',
  async run(ctx) {
    // 1. Verify the real refusal classifier produces content-vanished for an empty-diff vanished state.
    const vanished = repairOffClassDecision({ state: 'vanished' });
    equal(vanished?.cls, 'content-vanished');

    // 2. Model #58890 after merging origin/main with the proof scene committed on the repaired head.
    const oldHead = 'a'.repeat(40);
    const repairedHead = 'b'.repeat(40);
    let currentPr: PrInfo = {
      number: 58890,
      head: repairedHead,
      base: 'main',
      state: 'OPEN',
      draft: false,
      title: 'RECOVERY test failure 2DD48A257D15CFCE2FC6-8009',
      author: 'OP',
      files: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-58890-PROOF.ts'],
    };

    let receiptHead = oldHead;
    let focusedResult = { pass: 1, fail: 0 };
    let landCalls = 0;

    const deps: LandDeps = {
      now: () => new Date('2026-12-29T04:15:00Z'),
      stateRoot: join(ctx.universeRoot, 'land'),
      mode: 'live',
      synthetic: true,
      slots: 1,
      listPrs: async () => [currentPr],
      prNow: async () => currentPr,
      receipt: (number, wanted) =>
        number === 58890 && wanted === receiptHead
          ? {
              head: receiptHead,
              dir: ctx.universeRoot,
              rawDir: ctx.universeRoot,
              host: 'fixture',
              focused: ['src/ux-sim/goal-land-repair-58890-proof.test.ts'],
            }
          : null,
      olderReceiptHead: () => receiptHead,
      reviewHold: () => null,
      focused: () => focusedResult,
      security: () => [],
      land: async (target, receipt) => {
        equal(target.head, repairedHead);
        equal(receipt.head, repairedHead);
        landCalls++;
        return { rc: 0, text: 'synthetic merge' };
      },
      post: () => {},
      record: () => {},
    };

    // Stale receipt for the old head is refused before landing.
    const stale = await tickLand(deps);
    equal(stale.decisions[0]?.cls, 'stale-head');
    equal(landCalls, 0);

    // E1: If the merged head turns red on main's definitions, the land tick must refuse it.
    receiptHead = repairedHead;
    focusedResult = { pass: 0, fail: 1 };
    const red = await tickLand(deps);
    equal(red.decisions[0]?.action !== 'land', true);
    equal(landCalls, 0);

    // U1 / C1: With a green same-head receipt and non-empty diff, #58890 is accepted and lands.
    focusedResult = { pass: 1, fail: 0 };
    const ready = await tickLand(deps);
    equal(ready.decisions[0]?.action, 'land');
    equal(ready.decisions[0]?.head, repairedHead);
    equal(landCalls, 1);

    ctx.recorder.event('land-repair.58890', {
      vanishedCls: vanished?.cls,
      landCalls,
      repairedHead,
    });
    return { ok: true };
  },
}];
