import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as desktopScenes } from '../desktop/WINMAC-DOCUMENT-LOOKS-THE-SAME.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-9A5B15B63CE29989C95F-19466-PROOF',
  title: 'The recorded desktop document scene is registered and passes',
  async run(ctx) {
    const ref = 'desktop/WINMAC-DOCUMENT-LOOKS-THE-SAME';
    let resolved;
    try { resolved = resolveSimKitPackRef(ref); }
    catch (error) { return simWorldFailure(`${ref} is missing: ${String(error)}`); }
    if (resolved.world !== 'desktop' || !resolved.scenes.includes('WINMAC-DOCUMENT-LOOKS-THE-SAME')) {
      return simWorldFailure(`${ref} did not resolve to the requested scene`);
    }
    const row = loadSimWorldPack('desktop', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(item => item.id === 'WINMAC-DOCUMENT-LOOKS-THE-SAME');
    if (row?.module !== 'src/ux-sim/sim-world/desktop/WINMAC-DOCUMENT-LOOKS-THE-SAME.ts') {
      return simWorldFailure(`${ref} has the wrong module`);
    }
    const scene = desktopScenes.find(item => item.id === 'WINMAC-DOCUMENT-LOOKS-THE-SAME');
    if (!scene) return simWorldFailure(`${ref} module does not export the scene`);
    const outcome = await scene.run({ ...ctx, world: 'desktop', scenarioId: 'WINMAC-DOCUMENT-LOOKS-THE-SAME' });
    ctx.recorder.event('recovery.document-scene', { ref, ok: outcome.ok });
    return outcome.ok ? { ok: true } : simWorldFailure(`${ref} failed: ${outcome.diff}`);
  },
}];
