import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-0541CC771827A12F0EB6-REST-REMAINING',
  title: 'The registered Elan behavior-table device and its prior device paths run',
  async run(ctx) {
    const pack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
    for (const id of ['ELAN-BUILD-SIM-DEVICE', 'ELAN-RIGHTS-TURN-SIM-DEVICE', 'ELAN-ORGAN-MAIL-SIM-DEVICE']) {
      if (!pack.scenarios.some(row => row.id === id && row.module === 'src/ux-sim/sim-world/elan/build-sim-device.ts')) {
        return simWorldFailure(id, 'The Elan device scenario must remain registered');
      }
      const result = await runSimWorlds({ worldId: 'elan', only: id, engine: 'graph', seed: ctx.seed,
        stateRoot: join(ctx.universeRoot, 'elan'), runId: id, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok || result.scenarios.length !== 1 || result.scenarios[0]?.actual !== 'pass' || result.scenarios[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(result.scenarios), `${id} must pass through the real registered device`);
      }
      ctx.recorder.event('elan.device.proof', { id });
    }
    return { ok: true };
  },
}];
