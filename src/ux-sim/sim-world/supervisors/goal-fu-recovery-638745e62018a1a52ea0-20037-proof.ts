// The recorded repair was refused because a newer pinned main was not in the repair's history.
// Exercise the real hook and fleet delivery path in the shared diverged-base proof.
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './goal-fu-recovery-11d75bbe84e5687d0b7c-4283-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-638745E62018A1A52EA0-20037-PROOF',
  title: 'Repair accepts a diverged pinned base',
  async run(ctx) {
    const incident = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for 8f3849eb44aa38119f9b66497885fcb782c69f80 at 3c4189e0cca730ca01ad2757a06f41594857e224: Error: pinned repair base is not an ancestor of the proposed head Fix these errors, commit and retry the push. · turns 5 · session 245da810-1c1d-4a57-a415-cae941bd9e5e · last reply: Fix these errors, commit and retry the push.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded incident must be classified as repair-base-moved');
    ctx.recorder.event('repair.recorded-incident', { cause: cause.cause });
    return repairProof[0]!.run(ctx);
  },
}];
