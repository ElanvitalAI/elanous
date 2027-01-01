import { simWorldScenarios as canaryScenarios } from './canary-host-takes-no-tests-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...canaryScenarios[0]!, id: 'GOAL-LAND-REPAIR-62461-PROOF' },
];
