// Main already implements the recovery. Bind the existing real-graph proof to this board cell.
import { ok } from 'node:assert/strict';
import { simWorldScenarios as recoveryScenarios } from '../supervisors/goal-m5-spot-preempt-rehire-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-SPOT-PREEMPT-REHIRE',
  title: 'Synthetic spot preemption admits exactly one replacement on a different instance',
  async run(ctx) {
    const recovery = recoveryScenarios.find(scene => scene.id === 'GOAL-M5-SPOT-PREEMPT-REHIRE-PROOF');
    ok(recovery, 'the guardian recovery proof must exist');
    // Executes guardian watch/supply nodes and onboarding against fake cloud devices in this universe.
    // The shared proof checks literal counts: one ready replacement, two total launches,
    // one preemption, start/stop/start metering, and distinct host and instance identities.
    const result = await recovery.run(ctx);
    ctx.recorder.event('spot-preemption-recovery', { ok: result.ok });
    return result;
  },
}];
