import { simWorldScenarios as original } from './codex-run-use-read-during-a-step-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0],
  id: 'GOAL-LAND-REPAIR-65406-PROOF',
  title: 'Account usage remains enforced during a running step',
}];
