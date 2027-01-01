import { simWorldScenarios as checklist } from './spot-image-checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64473-PROOF',
  title: 'Image checklist rejects failed candidates and checks worker readiness',
  run: (ctx) => checklist[0]!.run(ctx),
}];
