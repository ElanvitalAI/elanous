import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { sceneStepEnv } from './same-leverage-next-install.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57967-PROOF',
  title: 'Repaired supervisor scene keeps the child root provenance and lands the next install',
  async run(ctx) {
    const env = sceneStepEnv({
      PATH: '/fixture/bin',
      ELANOUS_STATE_DIR: '/inherited',
      ELANOUS_STATE_DIR_SOURCE: 'derived',
    }, join(ctx.universeRoot, 'state'), join(ctx.universeRoot, 'seat'));
    if (env.ELANOUS_STATE_DIR_SOURCE !== 'explicit'
      || env.ELANOUS_STATE_DIR !== join(ctx.universeRoot, 'state')
      || env.ELANOUS_SEAT_STATE !== join(ctx.universeRoot, 'seat')) {
      return simWorldFailure('repaired child root must carry its explicit provenance', JSON.stringify(env));
    }

    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'SAME-LEVERAGE-NEXT-INSTALL', engine: 'both', seed: ctx.seed,
      stateRoot: join(ctx.universeRoot, 'same-leverage'), runId: 'same-leverage', expectBaseFile: null, isolate: 'inline',
    });
    if (!result.ok || result.scenarios.map(row => [row.engine, row.actual, row.verdict]).toString()
      !== [['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']].toString()) {
      return simWorldFailure('registered repaired scene must pass in both engines', JSON.stringify(result.scenarios));
    }
    ctx.recorder.event('land.repair.57967.proof', {
      stateDir: env.ELANOUS_STATE_DIR,
      stateDirSource: env.ELANOUS_STATE_DIR_SOURCE,
      engines: result.scenarios.map(row => row.engine),
    });
    return { ok: true };
  },
}];
