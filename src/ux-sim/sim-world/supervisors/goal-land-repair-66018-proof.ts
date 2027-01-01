// C1 E1 U1: exercise the repaired door and the behavior retained from main.
import { simWorldScenarios as existingProof } from './rebuild-pr-66018-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66018-PROOF',
  title: 'Judge door repair retains main behavior',
  run: ctx => existingProof[0]!.run(ctx),
}];
