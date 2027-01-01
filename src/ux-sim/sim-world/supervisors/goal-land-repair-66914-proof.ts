import { simWorldScenarios as modes } from './goal-land-repair-65414-proof.js';
import { simWorldScenarios as overflow } from './goal-shared-red-4a82e5fcaee081c9317cda39-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66914-PROOF',
  title: 'Agent mode and overflow contracts work together',
  async run(ctx) {
    const modeResult = await modes[0]!.run(ctx);
    if (!modeResult.ok) return modeResult;
    return overflow[0]!.run(ctx);
  },
}];
