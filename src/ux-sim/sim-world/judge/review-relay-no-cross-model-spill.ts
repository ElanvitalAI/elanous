import { simWorldScenarios as relayScenarios } from '../supervisors/review-relay-no-cross-model-spill.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-RELAY-NO-CROSS-MODEL-SPILL',
  title: 'Spot Gemini reviews stay pinned through the HQ relay',
  async run(ctx) {
    const failures: string[] = [];
    for (const scenario of relayScenarios) {
      const result = await scenario.run(ctx);
      ctx.recorder.event('review-relay-contract', { scenario: scenario.id, ok: result.ok });
      if (!result.ok) failures.push(`${scenario.id}: ${result.diff ?? result.reason}`);
    }
    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\n') };
  },
}];
