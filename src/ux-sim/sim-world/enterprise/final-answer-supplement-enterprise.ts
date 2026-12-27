import { simWorldScenarios as sharedScenarios } from './final-answer-supplement-not-cut-by-length.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = sharedScenarios.map((scenario) => ({
  ...scenario,
  id: `ENTERPRISE-${scenario.id}`,
}));
