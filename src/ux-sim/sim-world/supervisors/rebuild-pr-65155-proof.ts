// Reuse the PWA boundary scenario so this contract exercises the same real page and authenticated route.
import { simWorldScenarios as phoneScenes } from '../pwa/copied-on-the-phone-to-my-computer.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-65155-PROOF',
  title: 'Phone clipboard reaches the computer on one press',
  async run(ctx) {
    return phoneScenes[0]!.run(ctx);
  },
}];
