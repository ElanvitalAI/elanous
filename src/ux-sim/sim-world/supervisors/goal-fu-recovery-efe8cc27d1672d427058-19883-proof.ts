import { simWorldScenarios as readinessScenarios } from './guest-day-check-before-doors-rest-open.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-EFE8CC27D1672D427058-19883-PROOF',
  title: 'Guest readiness survives CLI startup and reports each prerequisite',
  async run(ctx) {
    const scenario = readinessScenarios.find(item => item.id === 'GUEST-DAY-CHECK-BEFORE-DOORS-REST-OPEN');
    if (!scenario) return simWorldFailure('Guest readiness scenario is missing');
    return scenario.run(ctx);
  },
}];
