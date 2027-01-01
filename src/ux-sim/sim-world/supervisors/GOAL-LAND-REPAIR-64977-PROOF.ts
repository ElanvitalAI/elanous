import { simWorldScenarios as undoScenes } from './elan-judge-undo-measure-undo-measure-3f5023592780b68e0facfa7d-rest-open.js';
import { simWorldDevices } from './build-sim-device.js';
import { recordPathsEligible } from '../../../kit/requirement-judge/record-eligibility.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export { simWorldDevices };

const id = 'GOAL-LAND-REPAIR-64977-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Undo judge scene remains compatible with main eligibility checks',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    if (!recordPathsEligible(['src/land/train-gates-without-types.ts']) || recordPathsEligible(['src/customer/payment.ts'])) {
      return simWorldFailure('Main record eligibility did not distinguish ordinary and sensitive paths', id);
    }
    const scene = undoScenes[0];
    if (!scene) return simWorldFailure('The undo judge scene is missing', id);
    const result = await scene.run(ctx);
    if (!result.ok) return simWorldFailure(`Undo judge scene failed: ${JSON.stringify(result)}`, id);
    return { ok: true };
  },
}];
