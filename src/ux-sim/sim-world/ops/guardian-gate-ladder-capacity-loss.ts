// Replay the existing resident-neuron fixtures in separate fake universes.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { simWorldScenarios as guardianScenarios } from '../supervisors/guardian-capacity-loss-ladder.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-GATE-LADDER-CAPACITY-LOSS',
  title: 'Guardian capacity loss recovery ladder replay',
  async run(ctx) {
    for (const id of [
      'GUARDIAN-CAPACITY-LOSS-LADDER',
      'GUARDIAN-CAPACITY-LOSS-LADDER-EDGES',
      'GUARDIAN-CAPACITY-LOSS-LADDER-EVENT',
    ]) {
      const scenario = guardianScenarios.find(row => row.id === id);
      assert.ok(scenario, `missing replay ${id}`);
      const result = await scenario.run({ ...ctx, scenarioId: id, universeRoot: join(ctx.universeRoot, id) });
      assert.deepEqual(result, { ok: true }, id);
      ctx.recorder.event('guardian-replay', { id });
    }
    return { ok: true };
  },
}];
