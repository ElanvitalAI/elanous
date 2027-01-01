// The recorded repair was refused because a newer pinned main was not in the repair's history.
// Exercise the real hook and fleet delivery path in the shared diverged-base proof.
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './goal-fu-recovery-11d75bbe84e5687d0b7c-4283-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-BE7211EFB7B8A3298066-19711-PROOF',
  title: 'Repair accepts a diverged pinned base',
  async run(ctx) {
    const incident = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for e5eacd1d0df2fb686ab5e029ad6436e074853b03 at c34bc990c6e7aba5d8057f959e9ba0fca98078a9: Error: pinned repair base is not an ancestor of the proposed head Fix these errors, commit and retry the push. · turns 5 · session 1374936d-4f31-46ee-953e-0330eb68a031 · last reply: Fix these errors, commit and retry the push.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded incident must be classified as repair-base-moved');
    ctx.recorder.event('repair.recorded-incident', { cause: cause.cause });
    return repairProof[0]!.run(ctx);
  },
}];
