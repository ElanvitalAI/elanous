import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as phoneScenarios } from '../desktop/WINMAC-ASKED-FROM-THE-PHONE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-A1ADB4A0D257FBE250CC-18732-PROOF',
  title: 'The phone handoff scene is registered and runs the approval path',
  async run(ctx) {
    const registered = loadSimWorldPack('desktop', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === 'WINMAC-ASKED-FROM-THE-PHONE');
    if (registered.length !== 1 || registered[0]?.module !== 'src/ux-sim/sim-world/desktop/WINMAC-ASKED-FROM-THE-PHONE.ts') {
      return simWorldFailure(JSON.stringify(registered), 'The phone scene must be registered exactly once with its module');
    }
    const scene = phoneScenarios.find(row => row.id === 'WINMAC-ASKED-FROM-THE-PHONE');
    if (!scene) return simWorldFailure('missing scene module', 'The registered phone scene must be runnable');
    const result = await scene.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('recovery.phone-scene', { registered: 1, ran: true });
    return { ok: true };
  },
}];
