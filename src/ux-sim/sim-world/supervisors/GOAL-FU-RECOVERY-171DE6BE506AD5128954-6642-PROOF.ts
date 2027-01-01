import { baselinePushProof } from './goal-case-repair-171de6be-6642-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-171DE6BE506AD5128954-6642-PROOF',
  title: 'An unavailable baseline blocks push without being classified as a type error',
  async run(ctx) {
    const seen = baselinePushProof(ctx.universeRoot);
    ctx.recorder.event('baseline-push', seen);
    const { unmeasured, red } = seen;
    if (unmeasured.status !== 1 || unmeasured.remoteUnchanged !== true
      || !unmeasured.stderr.includes('pre-push-tsc-unmeasured')
      || !unmeasured.stderr.includes('baseline compiler slot')
      || !unmeasured.stderr.includes('ledger full')
      || unmeasured.stderr.includes('Fix these errors')
      || unmeasured.feedback.retry !== false
      || !unmeasured.feedback.message.includes('baseline compiler slot')) {
      return simWorldFailure('C1: an unavailable baseline must refuse the push as unmeasured', JSON.stringify(unmeasured));
    }
    if (red.status !== 1 || red.remoteUnchanged !== true
      || !red.stderr.includes('pre-push-tsc-red') || !red.stderr.includes('TS2322')) {
      return simWorldFailure('C1: a changed-file diagnostic must still refuse the push as red', JSON.stringify(red));
    }
    return { ok: true };
  },
}];
