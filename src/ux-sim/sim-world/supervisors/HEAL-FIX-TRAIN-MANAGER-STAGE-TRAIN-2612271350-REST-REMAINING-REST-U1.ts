// The U1 pack runs the extended parent replay, without a second implementation of its assertions.
import { simWorldScenarios as parent } from './heal-fix-train-manager-stage-train-2612271350.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING-REST-U1',
  title: 'Stage train rest expires without stopping the line',
  run: parent[0]!.run,
}];
