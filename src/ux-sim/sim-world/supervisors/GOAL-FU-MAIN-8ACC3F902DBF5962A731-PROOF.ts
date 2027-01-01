import { simWorldScenarios as fallbackScenarios } from '../fleet/promise-kept-weave-edge-fallback.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8ACC3F902DBF5962A731-PROOF',
  title: 'Fallback routing respects available capabilities',
  run: (ctx) => fallbackScenarios[0]!.run(ctx),
}];
