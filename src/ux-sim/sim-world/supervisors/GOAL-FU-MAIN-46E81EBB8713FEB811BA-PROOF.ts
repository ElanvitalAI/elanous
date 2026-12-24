import { simWorldScenarios as original } from './TC-RX-LEVERS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-46E81EBB8713FEB811BA-PROOF',
  title: 'TC prescriptions recover the canary through the current liaison route',
  async run(ctx) {
    return original[0]!.run(ctx);
  },
}];
