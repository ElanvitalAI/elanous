import { simWorldScenarios as landed } from '../ops/seat-autopilot-default-off.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SEAT-AUTOPILOT-DEFAULT-OFF-PROOF',
  title: 'Coordinator autopilot defaults off and preserves explicit opt-in',
  run: landed[0]!.run,
}];
