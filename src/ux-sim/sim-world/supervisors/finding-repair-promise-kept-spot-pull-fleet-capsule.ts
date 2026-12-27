import { simWorldScenarios as original } from './promise-kept-spot-pull-fleet-capsule.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the same shipped CLI entry and mission-record check as the original scene.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'FINDING-REPAIR-PROMISE-KEPT-SPOT-PULL-FLEET-CAPSULE',
  title: 'Spot envelope references a started mission',
}];
