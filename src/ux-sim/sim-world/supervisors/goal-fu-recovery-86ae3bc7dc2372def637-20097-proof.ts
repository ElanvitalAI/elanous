import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './goal-fu-recovery-11d75bbe84e5687d0b7c-4283-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-86AE3BC7DC2372DEF637-20097-PROOF',
  title: 'Repair accepts a diverged pinned base',
  async run(ctx) {
    const incident = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for 07a04d1d9e0c21cd5e5347fcaf789d8cd8085922 at 8f1fb8365481ddf797c05c1a2b071c414ca4b122: Error: pinned repair base is not an ancestor of the proposed head Repair budget spent. Hand off the diagnostics. · turns 5 · session run-b95065a7-9e02-4547-925d-efeb9d943484 · last reply: Repair budget spent. Hand off the diagnostics.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded incident must be classified as repair-base-moved');
    ctx.recorder.event('repair.recorded-incident', { cause: cause.cause });
    return repairProof[0]!.run(ctx);
  },
}];
