// The contract ID runs the existing doorless-RX judge proof, without duplicating it.
import { simWorldScenarios as judgeScenarios } from './JUDGE-UP-SCENE-RED-0-4-21.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = judgeScenarios.map(scenario => ({
  ...scenario,
  id: 'COREFIX-48722-1',
}));
