import { simWorldScenarios as sourceBuildProof } from './goal-main-types-a13b314f2301-proof.js';
import type { SimWorldScenario } from '../types.js';

const existingProof = sourceBuildProof[0];
if (!existingProof) throw new Error('Source build proof is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-A2371B202C4B-PROOF',
  title: 'Source build approval options are required',
  run: existingProof.run,
}];
