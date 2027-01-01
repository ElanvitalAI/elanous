import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldScenarios as proofScenes } from './GOAL-LAND-REPAIR-63272-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BC8ADC2E5A',
  title: 'The designated repair proof runs the app log flow',
  async run(ctx) {
    const ref = resolveSimKitPackRef('supervisors/GOAL-LAND-REPAIR-63272-PROOF');
    if (ref.world !== 'supervisors' || ref.scenes.length !== 1 || ref.scenes[0] !== 'GOAL-LAND-REPAIR-63272-PROOF') {
      return simWorldFailure('Designated proof is not registered as one supervisor scene');
    }
    const scene = proofScenes.find(row => row.id === 'GOAL-LAND-REPAIR-63272-PROOF');
    if (!scene) return simWorldFailure('Designated proof scene is missing');
    const result = await scene.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('check', { id: 'C1-E1-U1', proof: 'GOAL-LAND-REPAIR-63272-PROOF' });
    return { ok: true };
  },
}];
