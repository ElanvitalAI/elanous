import { simWorldScenarios as scenarios } from '../desktop/studio-others-stay-contained.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = scenarios.map(scene => ({
  ...scene,
  id: 'GOAL-LAND-REPAIR-56149-PROOF',
  title: 'Goal proof: outside studios stay contained',
}));
