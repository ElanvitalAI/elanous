import { simWorldScenarios as proof } from './rebuild-pr-63444-proof.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63444-PROOF',
  title: 'Preserve host selections and literal metric compatibility',
  async run(ctx) {
    return proof[0]!.run(ctx);
  },
}];
