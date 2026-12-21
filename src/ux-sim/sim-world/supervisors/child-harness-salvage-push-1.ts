import { simWorldScenarios as harnessScenes } from '../harness/child-harness-salvage-push-1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...harnessScenes[0]!,
  id: 'GOAL-CHILD-HARNESS-SALVAGE-PUSH-1-PROOF',
}];
