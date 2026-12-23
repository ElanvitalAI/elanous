import { simWorldScenarios as source } from '../supervisors/COREFIX-50857-1.js';

export const simWorldScenarios = source.map((scenario) => ({
  ...scenario,
  id: 'GOAL-POST-LAND-CORE-50857-PROOF',
}));
