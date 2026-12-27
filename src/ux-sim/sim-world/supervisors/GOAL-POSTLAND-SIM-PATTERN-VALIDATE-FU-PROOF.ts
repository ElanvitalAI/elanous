import type { SimWorldScenario } from '../types.js';
import { trainScene } from './GOAL-MAIN-RED-PREVENT-POSTLAND-SIM-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POSTLAND-SIM-PATTERN-VALIDATE-FU-PROOF',
  title: 'Validate every train pattern and isolate an unrelated baseline failure',
  run: trainScene(true),
}];
