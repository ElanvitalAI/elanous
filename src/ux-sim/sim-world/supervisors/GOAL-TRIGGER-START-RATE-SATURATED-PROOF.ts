import type { SimWorldScenario } from '../types.js';
import { periodic } from '../ops/trigger-groups-owner-budget.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRIGGER-START-RATE-SATURATED-PROOF', title: 'Fed observation and rail start behind a crowded owner',
  run: periodic,
}];
