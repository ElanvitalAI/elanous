import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0AD60928382C23056075-PROOF',
  title: 'The recorded screen-to-weave scenario passes',
  async run(ctx) {
    const result = await runSimWorldPackInProcess({
      world: 'fleet', seed: ctx.seed, engine: ctx.engine,
      only: 'PROMISE-KEPT-SKYDIVE-SHOW-ONCE-BECOMES-WEAVE',
      runDir: join(ctx.universeRoot, 'fleet-proof'), packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/fleet/promise-kept-skydive-show-once-becomes-weave.json'),
      expectBaseFile: null,
    });
    const row = result.rows[0];
    if (result.rows.length !== 1 || row?.actual !== 'pass' || row.verdict !== 'pass') {
      return simWorldFailure(JSON.stringify(result), 'Recorded screen-to-weave scenario did not pass');
    }
    ctx.recorder.event('recovery.scenario-green', { scenario: row.scenario, engine: row.engine });
    return { ok: true };
  },
}];
