import { join } from 'node:path';
import { simWorldScenarios as body } from './REVIEW-LOOP-ELAN-BODY-DOORS.js';
import { proveDirections } from './GOAL-REVIEW-LOOP-ELAN-BODY-DOORS-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the live review-loop body as well as its decision and repair doors.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DIRECTION-AUTO-RECOMMEND',
  title: 'Review direction is decided and acted on from current-head facts',
  async run(ctx) {
    const result = await body[0]!.run(ctx);
    if (!result.ok) return result;
    await proveDirections(join(ctx.universeRoot, 'direction-proof'));
    return { ok: true };
  },
}];
