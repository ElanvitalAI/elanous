// Partial evidence: proof-name generation, scene registration and an empty isolated checklist.
// This does not claim access to the live goal ledger or to msg:481356.
import { elanGoalContract } from '../../../kit/fleet-conductor/external-goal.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldScenarios as failProof } from './GOAL-FAIL-STRUCT-0F759371CA807C295B79-1127-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-481356',
  title: 'Partial: inspect isolated checklist and FAIL-STRUCT proof registration',
  async run(ctx) {
    const contract = elanGoalContract('FAIL-STRUCT-0F759371CA807C295B79-1127', 'A queued car is a wait',
      { edge: 'already in queue', event: 'queue skips are classified as waits' });
    const ref = contract.core[0]!.proof.ref;
    if (ref !== 'supervisors/GOAL-FAIL-STRUCT-0F759371CA807C295B79-1127-PROOF')
      return simWorldFailure(ref, 'proof contract points to the wrong scene');
    const registered = resolveSimKitPackRef(ref);
    if (JSON.stringify(registered.scenes) !== '["GOAL-FAIL-STRUCT-0F759371CA807C295B79-1127-PROOF"]')
      return simWorldFailure(JSON.stringify(registered), 'proof scene is not registered');
    const result = await failProof[0]!.run(ctx);
    if (!result.ok) return result;
    const items = listChecklist('0.4.27', ctx.universeRoot).items;
    if (JSON.stringify(items) !== '[]') return simWorldFailure(JSON.stringify(items), 'isolated checklist should be empty');
    ctx.recorder.event('partial-evidence', { proofScene: ref, sceneRegistered: true, isolatedChecklistItems: items,
      liveGoalRegistration: 'unmeasured', originalMail: 'unmeasured' });
    return { ok: true };
  },
}];
