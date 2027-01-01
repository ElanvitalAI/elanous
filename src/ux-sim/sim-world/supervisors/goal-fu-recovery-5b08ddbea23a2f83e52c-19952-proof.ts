import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as repairProof } from './goal-fu-recovery-11d75bbe84e5687d0b7c-4283-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-5B08DDBEA23A2F83E52C-19952-PROOF',
  title: 'Recorded repair accepts diverged pinned main',
  async run(ctx) {
    const incident = 'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for b3f8750f1d16f8aca2ec0f631ce79df0f74bd392 at 1946e3978a5fd2b7a59002ec11edb52371cfee2b: Error: pinned repair base is not an ancestor of the proposed head Repair budget spent. Hand off the diagnostics. · turns 5 · session de39b77a-7097-4303-9909-e6461b71c1cc · last reply: Repair budget spent. Hand off the diagnostics.';
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: incident }, loadCausePolicy());
    if (cause.cause !== 'repair-base-moved') return simWorldFailure('recorded refusal must classify as repair-base-moved');
    ctx.recorder.event('repair.recorded-incident', { cause: cause.cause });
    return repairProof[0]!.run(ctx);
  },
}];
