import { loadPregateStepCheckpoints, parseStepCheckpointsFromStdout, savePregateStepCheckpoints, STEP_CHECKPOINT_PREFIX } from '../../../kit/gate-desk/pregate-step-checkpoints.js';
import { stoppedCheck } from '../review/stopped-check-keeps-finished-steps.js';
import type { SimWorldScenario } from '../types.js';

export const rebuildProof: SimWorldScenario = {
  id: 'REBUILD-PR-59145-PROOF',
  title: 'A stopped check keeps only finished steps for the same check',
  async run(ctx) {
    // Exercise the real detached collection and retry scene, including the memory stop.
    const result = await stoppedCheck.run(ctx);
    if (!result.ok) return result;

    const head = 'a'.repeat(40);
    const checkpoint = { name: 'focused', inputHash: 'b'.repeat(64), step: { name: 'focused', exit: 0 } };
    const line = STEP_CHECKPOINT_PREFIX + JSON.stringify(checkpoint);
    const failed = { ...checkpoint, step: { name: 'focused', exit: 1 } };
    const interrupted = { ...checkpoint, step: { name: 'focused', exit: 0, signal: 'SIGKILL' } };
    const timedOut = { ...checkpoint, step: { name: 'focused', exit: 0, timedOut: true } };
    const invalidLines = [failed, interrupted, timedOut].map(cp => STEP_CHECKPOINT_PREFIX + JSON.stringify(cp)).join('\n') + '\n';
    if (parseStepCheckpointsFromStdout(line).length !== 0 ||
        parseStepCheckpointsFromStdout(invalidLines).length !== 0 ||
        parseStepCheckpointsFromStdout(line + '\n').length !== 1) {
      return { ok: false, diff: 'Incomplete, failed, interrupted or timed-out checkpoints must not be recovered' };
    }
    const state = ctx.universeRoot;
    savePregateStepCheckpoints(state, '42002', head, [checkpoint]);
    if (loadPregateStepCheckpoints(state, '42002', head).length !== 1 ||
        loadPregateStepCheckpoints(state, '42003', head).length !== 0 ||
        loadPregateStepCheckpoints(state, '42002', 'c'.repeat(40)).length !== 0) {
      return { ok: false, diff: 'Checkpoints must be scoped to the PR and head' };
    }
    ctx.recorder.event('checkpoint-boundaries', { complete: true, failedRejected: true, interruptedRejected: true, timedOutRejected: true, scoped: true });
    return { ok: true };
  },
};
export const simWorldScenarios = [rebuildProof];
