import { equal } from 'node:assert/strict';
import { simWorldScenarios as shippedScene } from '../supervisors/goal-m5-spot-preempt-rehire-proof.js';
import type { SimWorldScenario } from '../types.js';

/**
 * PRODUCT: `src/res-graphs/spot-workers.ts` already contains the promised
 * watch → drain → supply → onboarding flow.  The shipped supervisors scene is
 * the narrow real-entry exercise for that product path; this elan-organ scene
 * exposes the same result in the requested device and records the contract
 * result without reimplementing the guardian.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-M5-SPOT-PREEMPT-REHIRE',
  title: 'A preempted spot is drained, re-rented once, and stops billing',
  async run(ctx) {
    const scenario = shippedScene.find(row => row.id === 'GOAL-M5-SPOT-PREEMPT-REHIRE-PROOF');
    if (!scenario) throw new Error('PRODUCT: shipped preemption proof scene is missing');
    const result = await scenario.run(ctx);
    equal(result.ok, true, `PRODUCT: expected the shipped spot preemption flow to pass, observed ${JSON.stringify(result)}`);
    ctx.recorder.event('spot.preempt-rehire', {
      entry: 'guardian-spot-workers and guardian-spot-watch',
      result: 'one-ready-replacement-and-one-old-meter-stop',
    });
    return { ok: true };
  },
}];
