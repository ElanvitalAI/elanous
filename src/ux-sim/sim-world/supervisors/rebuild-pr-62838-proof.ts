import { simWorldScenarios as originalScenarios } from './GUEST-DAY-CHECK-BEFORE-DOORS.js';
import { simWorldScenarios as liveScenarios } from './guest-day-check-before-doors-rest-open.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-62838-PROOF',
  title: 'Guest-day readiness before the doors open',
  async run(ctx) {
    for (const [scenarios, id] of [
      [originalScenarios, 'GUEST-DAY-CHECK-BEFORE-DOORS'],
      [liveScenarios, 'GUEST-DAY-CHECK-BEFORE-DOORS-REST-OPEN'],
    ] as const) {
      const scenario = scenarios.find(item => item.id === id);
      if (!scenario) return simWorldFailure(`Missing readiness scenario: ${id}`);
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
