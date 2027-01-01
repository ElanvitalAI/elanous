import { simWorldScenarios as existingProof } from './goal-main-types-aeb66ded054a-proof.js';
import type { SimWorldScenario } from '../types.js';

const proof = existingProof.find(scene => scene.id === 'GOAL-MAIN-TYPES-AEB66DED054A-PROOF');
if (!proof) throw new Error('Readonly recovery proof scene is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...proof,
  id: 'GOAL-MAIN-TYPES-7905C0FF6A09-PROOF',
  title: 'Readonly recovery test typechecks and dispatches safely',
}];
