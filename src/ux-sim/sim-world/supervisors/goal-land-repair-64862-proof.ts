import assert from 'node:assert/strict';
import { simWorldScenarios as fleetScenarios } from '../fleet/connect-grid-facts-recipe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64862-PROOF',
  title: 'Both facts recipe paths survive the scene repair',
  async run(ctx) {
    const events: string[] = [];
    const recorder = { ...ctx.recorder, event: (name: string) => { events.push(name); } };
    const result = await fleetScenarios[0]!.run({ ...ctx, recorder });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(events, ['facts-recipe-direct-result', 'facts-recipe-result']);
    return { ok: true };
  },
}];
