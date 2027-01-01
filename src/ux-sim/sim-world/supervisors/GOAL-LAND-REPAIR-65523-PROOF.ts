import { simWorldScenarios as carriedProof } from './goal-case-repair-bbcd2460-21791-1-proof.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the original product-path proof, including the no-repair mutant and body-only refusal.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65523-PROOF',
  title: 'Launch carries push limits and the body keeps its permitted reads',
  run: carriedProof[0]!.run,
}];
