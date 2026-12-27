// The same five desktop fixtures were repaired and proved under MAIN-TYPES-80D419846B3F.
// Reuse that scene so this recovery cell runs the actual compiler and strict context checks.
import { simWorldScenarios as desktopFixtureProof } from './goal-main-types-80d419846b3f-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F0C2572E2DEF-PROOF',
  title: 'Desktop context fixtures retain required product reader',
  async run(ctx) {
    return desktopFixtureProof[0]!.run(ctx);
  },
}];
