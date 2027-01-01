import { simWorldScenarios as original } from './heal-fix-host-check-of-spot-aws-12261346-05a0a295-2612300200.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the product's retirement tick and the original scene's no-repair replay.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'GOAL-LAND-REPAIR-63389-PROOF',
  title: 'A draining host refusal does not block other retirements or retry immediately',
}];
