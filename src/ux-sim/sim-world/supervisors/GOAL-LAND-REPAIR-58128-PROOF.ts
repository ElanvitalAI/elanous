import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { exerciseSameHeadRetry } from '../../../land-graph/train/same-head-retry.fixture.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58128-PROOF',
  title: 'Desktop device keeps both scenes and the train accepts a same-head receipt',
  async run(ctx) {
    const result = await runSimWorlds({ worldId: 'desktop', only: 'BUILD-SIM-DEVICE', engine: 'graph', seed: ctx.seed,
      stateRoot: join(ctx.universeRoot, 'desktop'), runId: 'device', expectBaseFile: null, isolate: 'inline' });
    if (!result.ok || result.scenarios.length !== 1 || result.scenarios[0]?.verdict !== 'pass') {
      return simWorldFailure(JSON.stringify(result.scenarios), 'Desktop device must pass through its registered entrypoint');
    }
    const root = join(ctx.universeRoot, 'train');
    mkdirSync(root, { recursive: true });
    const train = await exerciseSameHeadRetry(root, 58128);
    if (train.before.cars.length !== 0 || train.after.cars.length !== 1 || train.again.cars.length !== 1
      || train.after.cars[0]?.head !== train.head || train.after.cars[0]?.receipt !== train.dir
      || train.attempts.length !== 2 || !train.attempts[0]?.held || train.attempts[0]?.landed
      || !train.attempts[1]?.landed || train.attempts[1]?.receipt !== train.dir || train.lines.length !== 0) {
      return simWorldFailure(JSON.stringify(train), 'Train must wait and land once with the same-head receipt');
    }
    return { ok: true };
  },
}];
