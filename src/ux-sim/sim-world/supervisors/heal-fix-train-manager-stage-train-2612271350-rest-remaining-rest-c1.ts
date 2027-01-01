import { simWorldScenarios as parentScenes } from './heal-fix-train-manager-stage-train-2612271350-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

// C1 runs the extended prior replay itself, preserving all of its literal checks.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING-REST-C1',
  title: 'Stage train failure expires and the same queue continues',
  run: parentScenes[0]!.run,
}];
