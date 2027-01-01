// Run the real document tabs and API twice in the same universe, as the two engines and retries do.
import { simWorldScenarios as documents } from '../design/docs-in-hangul-word-powerpoint.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67122-PROOF',
  title: 'Office documents open and convert again in a fresh project',
  async run(ctx) {
    const first = await documents[0]!.run(ctx);
    if (!first.ok) return first;
    return documents[0]!.run(ctx);
  },
}];
