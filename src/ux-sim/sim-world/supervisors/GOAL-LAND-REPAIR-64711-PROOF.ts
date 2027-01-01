import { simWorldScenarios as translateFixShorten } from '../nexus/translate-fix-shorten-rest-open.js';
import { simWorldScenarios as chooseButtons } from '../pwa/choose-what-stands-on-my-buttons.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64711-PROOF',
  title: 'Text transform actions and phone chosen buttons both work together',
  async run(ctx) {
    const first = await translateFixShorten[0]!.run(ctx);
    if (!first.ok) return first;
    return chooseButtons[0]!.run(ctx);
  },
}];
