import { simWorldScenarios as previousScenarios } from './LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

// This synthetic scene cannot establish a live GitHub pregate result.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING-REST-REMAINING-REST-REMAINING',
  title: 'Preserve the previous PR 50119 repair proof',
  async run(ctx) {
    const previous = previousScenarios.find(scene => scene.id === 'LAND-REPAIR-50119-REST-REMAINING-REST-REMAINING-REST-REMAINING');
    if (!previous) return { ok: false, reason: 'Previous repair scene missing', diff: 'Expected the prior repair scene to be available.' };
    return previous.run(ctx);
  },
}];
