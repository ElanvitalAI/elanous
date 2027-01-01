// The repair proof uses the real document page, its tab bar and its phone edit queue.
import { simWorldScenarios as phoneScenes } from '../design/docs-phone-small-edits.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-67083-PROOF',
  title: 'Phone edits and the document tab bar work together',
  run: (ctx) => phoneScenes[0]!.run(ctx),
}];
