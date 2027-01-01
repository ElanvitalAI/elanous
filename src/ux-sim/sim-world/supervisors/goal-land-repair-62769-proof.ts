import { simWorldScenarios as speech } from '../fleet/SIX-WAYS-SEE-WHO-SAYS-WHAT.js';
import { simWorldScenarios as overflow } from './goal-shared-red-6df7c1b77dafd7bc6d42d9d5-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62769-PROOF',
  title: 'Member speech and agent overflow both work',
  async run(ctx) {
    const speechResult = await speech[0]!.run(ctx);
    if (!speechResult.ok) return speechResult;
    const overflowResult = await overflow[0]!.run(ctx);
    if (!overflowResult.ok) return overflowResult;
    return { ok: true };
  },
}];
