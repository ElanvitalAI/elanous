import { simWorldScenarios as orderScenes } from '../nexus/RULE-SAME-ORDER-NEW-STATE.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the original real-door contract, including legacy export/import and duplicate boundaries.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-64456-PROOF',
  title: 'Same order with a new state is a new event',
  run: (ctx) => orderScenes[0]!.run(ctx),
}];
