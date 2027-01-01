import { simWorldScenarios as liveKeyScenarios } from '../desktop/LIVE-EYES-KEY-STAYS-HOME.js';
import type { SimWorldScenario } from '../types.js';

// Run the shipped page and daemon door with the existing made-up service, not a git check.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63505-PROOF',
  title: 'Live credentials stay in the daemon',
  run: (ctx) => liveKeyScenarios[0]!.run(ctx),
}];
