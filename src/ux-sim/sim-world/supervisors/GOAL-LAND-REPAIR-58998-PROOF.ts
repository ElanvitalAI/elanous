import { simWorldScenarios as placementProof } from './GOAL-PLACE-ZERO-NAMES-EVERY-HOST-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58998-PROOF',
  title: 'Placement and capacity reporting retain both sets of host evidence',
  run: ctx => placementProof[0]!.run(ctx),
}];
