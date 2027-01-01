import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existingProof } from './GOAL-LAND-REPAIR-61549-PROOF.js';

// PR #61549 is already on main. Exercise its original real-harvest and boundary proof.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-61549-PROOF',
  title: 'Saved cut details and machine reasons survive real harvest',
  run: existingProof[0]!.run,
}];
