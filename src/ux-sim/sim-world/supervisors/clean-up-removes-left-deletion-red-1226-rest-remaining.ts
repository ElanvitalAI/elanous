import { strict as assert } from 'node:assert';
import { planVersionPrune } from '../../../cli/self-update.js';
import { simWorldScenarios as cleanup } from './CLEAN-UP-YIELDS-TO-THE-INSTALL.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEAN-UP-REMOVES-LEFT-DELETION-RED-1226-REST-REMAINING',
  title: 'Interrupted cleanup remains recovered on main',
  async run(ctx) {
    const entries = ['.retired-old', '1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333', '.deleting-old']
      .map((name, mtimeMs) => ({ name, mtimeMs }));
    assert.deepEqual(planVersionPrune(entries, '1.0.0-333333333333', '111111111', 1), {
      removed: ['.retired-old', '1.0.0-222222222222'],
      kept: ['1.0.0-111111111111', '1.0.0-333333333333'],
    });
    const result = await cleanup[0]!.run(ctx);
    assert.equal(result.ok, true);
    return { ok: true };
  },
}];
