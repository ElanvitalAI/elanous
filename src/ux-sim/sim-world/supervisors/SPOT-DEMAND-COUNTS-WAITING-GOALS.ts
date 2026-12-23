import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-DEMAND-COUNTS-WAITING-GOALS',
  title: 'Goals left behind when a placement pass runs out of time are still counted as server demand',
  async run(ctx) {
    const result = await runSimWorldPackInProcess({
      world: 'fleet',
      seed: ctx.seed,
      engine: ctx.engine,
      only: 'FLEET-PLACE-IN-TWO-MINUTES',
      runDir: join(ctx.universeRoot, 'fleet-run'),
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
      expectBaseFile: null,
    });
    const observed = result.rows.map(row => [row.scenario, row.actual, row.verdict]);
    ctx.recorder.event('fleet.place.in.two.minutes', { engine: ctx.engine, observed });
    if (JSON.stringify(observed) !== JSON.stringify([['FLEET-PLACE-IN-TWO-MINUTES', 'pass', 'pass']])) {
      return simWorldFailure(`fleet/FLEET-PLACE-IN-TWO-MINUTES did not pass: ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
