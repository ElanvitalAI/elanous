import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './goal-fu-recovery-11d75bbe84e5687d0b7c-4283-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-E9889A861D215B8E9F5E-20030-PROOF',
  title: 'Recorded repair survives diverged main',
  async run(ctx) {
    const incident = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for 541e938bbc0635519d908ee92ce89498887662f9 at 2ae077c1b4b20db075abab4efd193c06d344f4cf: Error: pinned repair base is not an ancestor of the proposed head Repair budget spent. Hand off the diagnostics. · turns 5 · session b6434e8a-3d82-4620-a950-4bf2057cafcd · last reply: Repair budget spent. Hand off the diagnostics.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded refusal must classify as repair-base-moved');
    ctx.recorder.event('repair.recorded-incident', { cause: cause.cause });
    return repairProof[0]!.run(ctx);
  },
}];
