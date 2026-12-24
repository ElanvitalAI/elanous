// Exercise the live review-direction entry point with isolated review rows and fake mail/desk devices.
import { proveDirections } from '../supervisors/GOAL-REVIEW-LOOP-ELAN-BODY-DOORS-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-REVIEW-DIRECTION-AUTO-RECOMMEND',
  title: 'Review rounds automatically decide and route direction',
  async run(ctx) {
    await proveDirections(ctx.universeRoot);
    return { ok: true };
  },
}];
