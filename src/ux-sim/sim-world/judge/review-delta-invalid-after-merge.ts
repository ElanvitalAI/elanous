import { simWorldScenarios as supervisorScenarios } from '../supervisors/review-delta-invalid-after-merge.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DELTA-INVALID-AFTER-MERGE',
  title: 'A merged PR heals an invalid delta with one full review',
  async run(ctx) {
    for (const scenario of supervisorScenarios) {
      const outcome = await scenario.run(ctx);
      ctx.recorder.event('review.delta-merge-check', { scenario: scenario.id, ok: outcome.ok });
      if (!outcome.ok) return outcome;
    }
    return { ok: true };
  },
}];
