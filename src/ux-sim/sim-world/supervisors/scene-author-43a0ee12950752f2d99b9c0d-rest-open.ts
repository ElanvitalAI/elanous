// Keep the existing recovery scene and measure its open failure through the shipped proof entry.
import { simWorldScenarios as existing } from './goal-case-repair-c3c5a367-13010-1-proof.js';
import { simWorldScenarios as proof } from './goal-fu-recovery-c3c5a367b1b741b9bfe7-13010-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-43A0EE12950752F2D99B9C0D-REST-OPEN',
  title: 'Recovery proof agrees with the recorded failure and fleet outcome',
  async run(ctx) {
    const previous = existing.find(s => s.id === 'GOAL-CASE-REPAIR-C3C5A367-13010-1-PROOF');
    if (!previous) return simWorldFailure('existing recovery scene is missing');
    const previousResult = await previous.run(ctx);
    ctx.recorder.event('existing-recovery-scene', { ok: previousResult.ok });
    if (!previousResult.ok) return simWorldFailure('existing recovery scene failed');

    const recovery = proof.find(s => s.id === 'GOAL-FU-RECOVERY-C3C5A367B1B741B9BFE7-13010-PROOF');
    if (!recovery) return simWorldFailure('recovery proof scenario is missing');
    const result = await recovery.run(ctx);
    ctx.recorder.event('recovery-proof-evidence', { ok: result.ok });
    if (!result.ok) return simWorldFailure('recovery proof failed', JSON.stringify(result));
    return { ok: true };
  },
}];
