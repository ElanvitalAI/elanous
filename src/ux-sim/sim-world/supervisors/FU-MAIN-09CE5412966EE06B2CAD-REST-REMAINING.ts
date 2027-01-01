import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-09CE5412966EE06B2CAD-REST-REMAINING',
  title: 'Windows native sign-in, first answer, and retry remain working',
  async run(ctx) {
    const pack = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT);
    for (const id of ['WIN-NATIVE-BRAIN-SCENE', 'WIN-NATIVE-BRAIN-SCENE-EDGES']) {
      if (!pack.scenarios.some(row => row.id === id && row.module === 'src/ux-sim/sim-world/desktop/win-native-brain-scene.ts')) {
        return simWorldFailure(id, 'The Windows native brain scene must remain registered');
      }
      const result = await runSimWorlds({ worldId: 'desktop', only: id, engine: 'graph', seed: ctx.seed,
        stateRoot: join(ctx.universeRoot, id), runId: id, expectBaseFile: null, isolate: 'inline' });
      if (!result.ok || result.scenarios.length !== 1 || result.scenarios[0]?.actual !== 'pass' || result.scenarios[0]?.verdict !== 'pass') {
        return simWorldFailure(JSON.stringify(result.scenarios), `${id} must pass through the real desktop scene`);
      }
      ctx.recorder.event('desktop.native-brain.proof', { id });
    }
    return { ok: true };
  },
}];
