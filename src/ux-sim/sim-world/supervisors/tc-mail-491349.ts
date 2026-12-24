import { join } from 'node:path';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import { simWorldScenarios as handCell } from './tc-mail-483040.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-491349',
  title: 'CLEAR hand cell and E4 recovery for mail 491349',
  async run(ctx) {
    // The existing real-path scene checks discovery, the proof test and the hand board.
    const hand = await handCell[0]!.run(ctx);
    if (!hand.ok) return hand;
    // exercise verifies the exact synthetic scene-missing mail and drives the dispatcher.
    const result = await exercise(join(ctx.universeRoot, `mail-491349-${ctx.seed}-${ctx.engine}`), ctx.seed, {
      cell: 'CLEAR-FU-49193',
      head: '98d992aaa4354b83ffe6ae3789df950a49ec4d56',
      path: 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49193-PROOF.test.ts',
    });
    ctx.recorder.event('tc-mail-491349.e4', result);
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen || first.supply !== 1 || first.receipts !== 1 ||
        first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 ||
        result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2)
      return { ok: false, reason: 'E4 did not request the scene or resume', diff: JSON.stringify(result) };
    return { ok: true };
  },
}];
