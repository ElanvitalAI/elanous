import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { simWorldScenarios as hookProof } from './goal-fu-recovery-c1b98e826bbbefead8c1-21620-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-B6E457C1D813860A8185-21864-PROOF',
  title: 'Name repair diff buffer exhaustion',
  async run(ctx) {
    const reason = 'repair-diff-refused Repair diff refused for 7fe388308f91db3b6f6aeec16f475baaed8129c3 at 78baed0f564a95be5e2256ee7163b50cc93f503c: SystemError: spawnSync git ENOBUFS (stdout or stderr buffer reached maxBuffer size limit)';
    const policy = loadCausePolicy();
    const cause = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy);
    if (cause.cause !== 'repair-diff-buffer-exhausted' || cause.owner !== 'TC') return simWorldFailure(`expected repair-diff-buffer-exhausted owned by TC, got ${cause.cause} / ${cause.owner}`);
    const unrelated = causeOf({ class: 'agent-fail', reason: 'network ENOBUFS' }, policy);
    if (unrelated.cause === 'repair-diff-buffer-exhausted') return simWorldFailure('unrelated ENOBUFS must not be classified as repair diff exhaustion');
    ctx.recorder.event('repair.recorded-incident', { cause: cause.cause, owner: cause.owner });
    return hookProof[0]!.run(ctx);
  },
}];
