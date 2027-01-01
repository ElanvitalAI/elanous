// Exercise the repaired pool scene alongside the recorder methods added on main.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as poolProof } from './cause-elsewhere-55adb11e79.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65613-PROOF',
  title: 'Pool event proof and main recorder behavior coexist',
  async run(ctx) {
    const scene = poolProof[0];
    if (!scene) return simWorldFailure('Pool proof is missing', 'missing pool proof');
    ctx.recorder.onProgress({ stage: 'pool-proof', message: 'running' });
    ctx.recorder.nodeLifecycle({ phase: 'arrival', nodeId: ctx.scenarioId, attempt: 1, visit: 1 });
    const seam = ctx.recorder.wrapSeams({ value: () => 'kept' });
    if (seam.value() !== 'kept') return simWorldFailure('Wrapped seam changed its result', 'recorder seam changed');
    const outcome = await scene.run(ctx);
    if (!outcome.ok) return outcome;
    ctx.recorder.event('land-repair-proof', { pool: 'passed', recorder: 'kept' });
    return { ok: true };
  },
}];
