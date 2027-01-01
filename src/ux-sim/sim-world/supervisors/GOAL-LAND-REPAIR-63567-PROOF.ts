import { simWorldScenarios as adaptiveMemoryScenarios } from './goal-mshq-vm-adaptive-memory-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...adaptiveMemoryScenarios[0]!,
  id: 'GOAL-LAND-REPAIR-63567-PROOF',
  title: 'Adaptive VM memory admission and carrier pressure watcher work through the real transport',
}];
