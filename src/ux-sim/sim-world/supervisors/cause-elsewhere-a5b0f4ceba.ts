import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as treatmentScenes } from './antibody-treatment-guards.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A5B0F4CEBA',
  title: 'Antibody treatment scene registration',
  async run(ctx) {
    const shard = resolveSimKitPackRef('supervisors/immune-antibody-pr-auto');
    const requested = resolveSimKitPackRef('supervisors/ANTIBODY-TREATMENT-GUARDS');
    const shardOk = JSON.stringify(shard.scenes) === JSON.stringify(['IMMUNE-ANTIBODY-PR-AUTO', 'ANTIBODY-TREATMENT-GUARDS']);
    const row = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(scene => scene.id === 'ANTIBODY-TREATMENT-GUARDS');
    const requestedOk = requested.kind === 'scene' && JSON.stringify(requested.scenes) === JSON.stringify(['ANTIBODY-TREATMENT-GUARDS'])
      && row?.module === 'src/ux-sim/sim-world/supervisors/antibody-treatment-guards.ts';
    const treatment = treatmentScenes.find(scene => scene.id === 'ANTIBODY-TREATMENT-GUARDS');
    const result = await treatment?.run(ctx);
    ctx.recorder.event('antibody.registration', { shardOk, requestedOk, treatmentOk: result?.ok === true });
    return shardOk && requestedOk && result?.ok === true ? { ok: true } : simWorldFailure('Antibody scene registration or execution failed');
  },
}];
