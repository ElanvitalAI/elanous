import { strict as assert } from 'node:assert';
import { simWorldScenarios as scenes } from './canary-hold-gate-desk-refusal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62426-PROOF',
  title: 'Canary probe hold protects all placement doors',
  async run(ctx) {
    const result = await scenes[1]!.run(ctx);
    assert.equal(result.ok, true, 'real probe and placement doors preserve both sides');
    return { ok: true };
  },
}];
