import { simWorldScenarios as supervisorProof } from '../land/goal-land-graph-submit-retire-proof.js';
import type { SimWorldScenario } from '../types.js';

// Both board and supervisor packs exercise the same live wiring and train handoff.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GRAPH-SUBMIT-RETIRE',
  title: 'Only the train lands ready PRs while land-graph handles notices, finishers and refusals',
  run: supervisorProof[0]!.run,
}];
