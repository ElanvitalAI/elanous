import { simWorldScenarios as sleepWake } from '../nexus/apps-sleep-wake-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65889-PROOF',
  title: 'Sleep and wake retain the dynamic manifest and request metrics',
  run: ctx => sleepWake[0]!.run(ctx),
}];
