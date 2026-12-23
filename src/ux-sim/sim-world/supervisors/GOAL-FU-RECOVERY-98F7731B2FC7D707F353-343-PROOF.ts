// The contract's proof: the same review-shortage check the ops scene runs, on the supervisors device.
import { openReviewShortage } from '../ops/fu-recovery-98f7731b2fc7d707f353-343.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WAIT_MIN = 110.03803333333333;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-98F7731B2FC7D707F353-343-PROOF',
  title: 'An open review shortage is observed again, not counted again',
  async run(ctx) {
    const seen = await openReviewShortage(ctx);
    ctx.recorder.event('review-shortage-proof', seen);
    if (!seen.fleetScale || !seen.id.startsWith('98F7731B2FC7D707F353-') || seen.openRows !== 1 || seen.count !== 1 ||
        seen.observations !== 3 || seen.structural !== null || seen.promoted.length !== 0 ||
        !seen.latestEvidence.includes('Review 1 p50 ' + (WAIT_MIN + 3) + 'm') || !seen.latestEvidence.includes('Blocked picks 0') ||
        seen.laterEvidence.length !== 3)
      return simWorldFailure(JSON.stringify(seen), 'Open review shortage was not kept as one incident');
    return { ok: true };
  },
}];
