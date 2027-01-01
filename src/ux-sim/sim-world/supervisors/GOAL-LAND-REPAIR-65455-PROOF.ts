import { simWorldScenarios as recovery } from './GOAL-FU-RECOVERY-E3501B7C7A64B05BCCEB-6066-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65455-PROOF',
  title: 'Recovery preserves gate evidence and notification recovery',
  async run(ctx) {
    const scenario = recovery.find(s => s.id === 'GOAL-FU-RECOVERY-E3501B7C7A64B05BCCEB-6066-PROOF');
    if (!scenario) return simWorldFailure('recovery proof missing');
    return await scenario.run(ctx);
  },
}];
