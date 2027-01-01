// Reuse the full synthetic hands workflow so its words and split boundaries run
// under the supervisors proof address as well as its original fleet address.
import { simWorldScenarios as handsScenarios } from '../green-grid/GREEN-HANDS-WORK.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58816-PROOF',
  title: 'Words and split boundaries in the green hands workflow',
  async run(ctx) {
    const hands = handsScenarios.find(scene => scene.id === 'GREEN-HANDS-WORK');
    if (!hands) throw new Error('GREEN-HANDS-WORK scene is missing');
    return hands.run(ctx);
  },
}];
