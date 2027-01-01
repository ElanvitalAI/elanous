import { simWorldScenarios as previousScenarios } from './LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic evidence only: a live GitHub pregate receipt remains necessary.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING-REST-REMAINING',
  title: 'Preserve the previous PR 50119 repair scene',
  async run(ctx) {
    const previous = previousScenarios.find(scene => scene.id === 'LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING');
    if (!previous) return { ok: false, reason: 'Previous repair scene missing', diff: 'Expected the prior repair scene to be available.' };
    return previous.run(ctx);
  },
}];
