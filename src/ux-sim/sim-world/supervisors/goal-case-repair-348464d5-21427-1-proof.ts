import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-348464D5-21427-1-PROOF',
  title: 'The promised trio scene runs the original checks',
  async run(ctx) {
    try {
      const pack = resolveSimKitPackRef('desktop/PROMISE-KEPT-TRIO-ONE-RUN');
      assert.deepEqual(pack.scenes, ['PROMISE-KEPT-TRIO-ONE-RUN']);
      const result = await runSimWorlds({ worldId: 'desktop', only: 'PROMISE-KEPT-TRIO-ONE-RUN', seed: ctx.seed,
        engine: ctx.engine, stateRoot: join(ctx.universeRoot, 'inner'), runId: 'promised-trio', isolate: 'inline', expectBaseFile: null });
      assert.deepEqual(result.scenarios.map(row => [row.scenario, row.actual, row.verdict]),
        [['PROMISE-KEPT-TRIO-ONE-RUN', 'pass', 'pass']]);
      return { ok: true };
    } catch (error) {
      return simWorldFailure('promised trio scene', error instanceof Error ? error.message : String(error));
    }
  },
}];
