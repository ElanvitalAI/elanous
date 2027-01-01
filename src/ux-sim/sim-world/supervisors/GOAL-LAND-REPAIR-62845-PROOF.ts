import { simWorldScenarios as unreadable } from './host-question-unreadable-approvals.js';
import { simWorldScenarios as patience } from './host-question-reminds-then-second-person.js';
import { simWorldScenarios as takenDown } from './HOST-TAKES-A-RESULT-DOWN.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62845-PROOF',
  title: 'Guest questions survive unreadable approvals while taken-down work stays hidden',
  async run(ctx) {
    for (const scene of [unreadable[0]!, patience[0]!, takenDown[0]!]) {
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
