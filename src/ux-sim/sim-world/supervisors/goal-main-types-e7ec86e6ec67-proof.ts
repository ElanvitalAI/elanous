import assert from 'node:assert/strict';
import { simWorldScenarios as repairedScenarios } from './case-repair-8f82dc19-5343-1-rest-w1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-E7EC86E6EC67-PROOF',
  title: 'Registered cut scenarios have their required identifiers',
  async run(ctx) {
    assert.deepEqual(repairedScenarios.map(scenario => scenario.id), [
      'CASE-REPAIR-8F82DC19-5343-1-REST-W1',
      'CASE-REPAIR-8F82DC19-5343-1-REST-W1-SAVED-CUTS',
      'GOAL-LAND-REPAIR-61477-PROOF',
      'GOAL-LAND-REPAIR-61553-PROOF',
    ], 'all shipped scenarios retain their required ids');
    const scenario = repairedScenarios[1];
    assert.ok(scenario, 'the repaired scenario is registered');
    const result = await scenario.run(ctx);
    assert.deepEqual(result, { ok: true }, 'the repaired scenario runs through the conductor');
    return { ok: true };
  },
}];
