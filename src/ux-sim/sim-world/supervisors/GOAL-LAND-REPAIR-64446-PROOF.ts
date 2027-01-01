import { simWorldScenarios as documentScenarios } from '../design/DOCS-BROKEN-FILE-HEALS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = documentScenarios.map((scene) => ({
  ...scene,
  id: 'GOAL-LAND-REPAIR-64446-PROOF',
}));
