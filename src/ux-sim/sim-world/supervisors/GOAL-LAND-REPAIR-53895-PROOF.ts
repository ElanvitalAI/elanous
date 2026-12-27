import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { exerciseSameHeadRetry } from '../../../land-graph/train/same-head-retry.fixture.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53895-PROOF',
  title: 'Both Elan device scenarios run and the train requires the same-head receipt',
  async run(ctx) {
    const pack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
    for (const id of ['ELAN-RIGHTS-TURN-SIM-DEVICE', 'ELAN-BUILD-SIM-DEVICE']) {
      if (!pack.scenarios.some(row => row.id === id && row.module === 'src/ux-sim/sim-world/elan/build-sim-device.ts')) {
        return simWorldFailure(id, 'Both Elan scenarios must be registered in the pack');
      }
      const result = await runSimWorlds({ worldId: 'elan', only: id, engine: 'graph', seed: ctx.seed,
        stateRoot: join(ctx.universeRoot, 'elan'), runId: id, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok || result.scenarios.length !== 1 || result.scenarios[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(result.scenarios), `${id} must pass through the registered pack`);
      }
    }
    const trainRoot = join(ctx.universeRoot, 'train');
    mkdirSync(trainRoot, { recursive: true });
    const train = await exerciseSameHeadRetry(trainRoot, 53895);
    if (train.before.cars.length !== 0 || train.after.cars.length !== 1 || train.again.cars.length !== 1
      || train.after.cars[0]?.head !== train.head || train.after.cars[0]?.receipt !== train.dir
      || train.attempts.length !== 2 || !train.attempts[0]?.held || train.attempts[0]?.landed
      || !train.attempts[1]?.landed || train.attempts[1]?.receipt !== train.dir || train.lines.length !== 0) {
      return simWorldFailure(JSON.stringify(train), 'Train must wait, retry and land once with the same-head receipt');
    }
    ctx.recorder.event('land.repair.53895.proof', { head: train.head, attempts: train.attempts.length });
    return { ok: true };
  },
}];
