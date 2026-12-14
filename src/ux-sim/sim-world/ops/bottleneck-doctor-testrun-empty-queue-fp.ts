import { simWorldScenarios as supervisors } from '../supervisors/bottleneck-doctor-testrun-empty-queue-fp.js';
import type { SimWorldScenario } from '../types.js';

// The cell's single ops entry runs all three contract scenes against the real supervisors.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTTLENECK-DOCTOR-TESTRUN-EMPTY-QUEUE-FP',
  title: 'Test-run queue evidence for doctor and council',
  async run(ctx) {
    for (const scene of supervisors) {
      const outcome = await scene.run(ctx);
      ctx.recorder.event('contract-scene', { id: scene.id, ok: outcome.ok });
      if (!outcome.ok) return outcome;
    }
    return { ok: true };
  },
}];
