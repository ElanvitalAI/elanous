import { createCapsulePolicy } from '../../../core-turn/capsule-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-SMALL-GOAL-TIMEOUT-1',
  title: 'Configured minute timeouts and proportional small-goal caps',
  async run(ctx) {
    const cases = [
      { minutes: 90, size: 4, reference: 4, expected: 5_400_000 },
      { minutes: 30, size: 4, reference: 4, expected: 1_800_000 },
      { minutes: 90, size: 2, reference: 4, expected: 2_700_000 },
      { minutes: 90, size: 1, reference: 4, expected: 1_350_000 },
      { minutes: 90, size: 8, reference: 4, expected: 5_400_000 },
    ];
    const policy = createCapsulePolicy({ turnConfig: () => ({}) });
    for (const c of cases) {
      const actual = policy.goalTimeoutCapMs({ goalTimeoutMin: c.minutes }, c.size, c.reference);
      ctx.recorder.event('goal-timeout-cap', { ...c, actual });
      if (actual !== c.expected) return { ok: false, diff: `expected ${c.expected}, got ${actual}`, reason: 'Goal timeout cap differs from the literal expectation' };
    }
    return { ok: true };
  },
}];
