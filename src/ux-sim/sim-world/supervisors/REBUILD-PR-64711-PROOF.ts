import { simWorldScenarios as transform } from '../nexus/translate-fix-shorten-rest-open.js';
import { simWorldScenarios as buttons } from '../pwa/choose-what-stands-on-my-buttons.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-64711-PROOF',
  title: 'Text transformations and chosen phone buttons',
  async run(ctx) {
    const result = await transform[0]!.run(ctx);
    return result.ok ? buttons[0]!.run(ctx) : result;
  },
}];
