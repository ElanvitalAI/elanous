import { moneyScene } from './GOAL-OPS-VALUES-MONEY-KEYS-PROOF.js';
import { simWorldScenarios as repairedMoney } from './OPS-VALUES-MONEY-KEYS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48069-PROOF',
  title: 'The repaired money doors remain green with main policy consumers',
  async run(ctx) {
    const repaired = await repairedMoney[0]!.run(ctx);
    if (!repaired.ok) return repaired;
    try {
      const mainResult = await moneyScene(ctx.universeRoot);
      ctx.recorder.event('land-repair-48069', {
        // source: #48069
        pr: 48069,
        repaired: 'OPS-VALUES-MONEY-KEYS',
        mainConsumer: 'GOAL-OPS-VALUES-MONEY-KEYS-PROOF',
        preserved: true,
        result: mainResult,
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: String(error), diff: 'main consumer rejected repaired money doors' };
    }
  },
}];
