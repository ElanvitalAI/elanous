import { simWorldScenarios as landed } from '../land/mission-harvest-postland-bundle-fu.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the landed regression's real conductor entry points and its complete assertions.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...landed[0]!,
  id: 'GOAL-MISSION-HARVEST-POSTLAND-BUNDLE-FU-PROOF',
}];
