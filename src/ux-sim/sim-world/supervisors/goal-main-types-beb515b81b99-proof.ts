import assert from 'node:assert/strict';
import { simWorldScenarios as repairedScenarios } from './case-repair-8f82dc19-5343-1-rest-w1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-BEB515B81B99-PROOF',
  title: 'Cut scenarios retain their required identifiers',
  async run(ctx) {
    assert.deepEqual(repairedScenarios.map(scenario => scenario.id), [
      'CASE-REPAIR-8F82DC19-5343-1-REST-W1',
      'CASE-REPAIR-8F82DC19-5343-1-REST-W1-SAVED-CUTS',
      'GOAL-LAND-REPAIR-61477-PROOF',
      'GOAL-LAND-REPAIR-61553-PROOF',
    ], 'each shipped scenario has its required identifier');
    const scene = repairedScenarios.find(scenario => scenario.id === 'CASE-REPAIR-8F82DC19-5343-1-REST-W1-SAVED-CUTS');
    assert.ok(scene, 'saved-cuts scenario is registered');
    assert.deepEqual(await scene.run(ctx), { ok: true }, 'saved cuts run through the real conductor');
    return { ok: true };
  },
}];
