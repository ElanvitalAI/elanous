import { join } from 'node:path';
import { runYieldScene, simWorldScenarios as yieldScenarios } from '../fleet/fleet-yield-capacity-mix.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the landed scene itself, then independently check the conductor's selected IDs.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-993F2DADCAC8BBF452B9-PROOF',
  title: 'Fleet yield scene accepts the actual newest repair selection',
  async run(ctx) {
    ctx.recorder.step('landed-yield-scene');
    const landed = await yieldScenarios[0]!.run(ctx);
    ctx.recorder.event('landed-yield-result', landed);
    if (!landed.ok) return landed;
    const result = await runYieldScene(join(ctx.universeRoot, 'independent'));
    const actual = [...result.mix.batch].sort();
    const expected = ['FEAT-Q0', 'FEAT-Q1', 'FEAT-Q2', 'LAND-REPAIR-505', 'LAND-REPAIR-506', 'LAND-REPAIR-507'];
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    ctx.recorder.event('selected-batch', { actual, expected, ok });
    return ok ? { ok: true } : { ok: false, reason: 'incorrect feature and repair batch', diff: JSON.stringify({ actual, expected }) };
  },
}];
