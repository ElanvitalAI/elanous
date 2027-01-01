import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './goal-fu-recovery-11d75bbe84e5687d0b7c-4283-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-D82B4D0EA16D96FB57D4-19868-PROOF',
  title: 'Recorded repair accepts diverged main',
  async run(ctx) {
    const incident = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for a677739947b45153303f4ed14b2682493271f5aa at f11c5dfc70b899a0a9812f42a413416bc3525680: Error: pinned repair base is not an ancestor of the proposed head Repair budget spent. Hand off the diagnostics. · turns 5 · session 8770123a-cbed-4552-b3cf-750f2cd7e784 · last reply: Repair budget spent. Hand off the diagnostics.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded refusal must classify as repair-base-moved');
    ctx.recorder.event('repair.recorded-incident', { cause: cause.cause });
    return repairProof[0]!.run(ctx);
  },
}];
