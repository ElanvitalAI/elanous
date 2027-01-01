import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './GOAL-FU-RECOVERY-0B2BFE6C993AC47D3E5B-200-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F6844171FEE41D86E6F9-20011-PROOF',
  title: 'A repair survives a newer pinned main',
  async run(ctx) {
    const incident = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for 60c12368f8d5fa6adea3203bc3211f97b6d70de9 at 5d39ab559389ef84a0f432ed2457b1badd85fc54: Error: pinned repair base is not an ancestor of the proposed head Fix these errors, commit and retry the push.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded refusal must classify as repair-base-moved');
    const proof = repairProof[0];
    if (!proof) return simWorldFailure('repair simulation is missing');
    return await proof.run(ctx);
  },
}];
