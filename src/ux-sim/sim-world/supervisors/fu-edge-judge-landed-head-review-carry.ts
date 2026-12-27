// Reuse the existing real-door regression and its original review-carry checks.
import { simWorldScenarios as landedScenes } from './judge-landed-head-review-carry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...landedScenes[0]!,
  id: 'FU-EDGE-JUDGE-LANDED-HEAD-REVIEW-CARRY',
  title: 'Two PR review carry fetches the current PR head',
}];
