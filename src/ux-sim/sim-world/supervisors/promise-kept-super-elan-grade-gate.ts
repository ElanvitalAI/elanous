// Preserve the existing supervisor scene and enter it through the shipped SimKit scene registry.
import { simWorldScenarios as previous } from './super-elan-grade-gate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SUPER-ELAN-GRADE-GATE',
  title: 'Super grade rejects malformed KPI references',
  async run(ctx) {
    return previous[0]!.run(ctx);
  },
}];
