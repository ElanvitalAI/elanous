import { simWorldScenarios as guestDayScenarios } from './guest-day-by-the-clock.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63718-PROOF',
  title: 'Guest hours run through the real device door',
  run: (ctx) => guestDayScenarios[0]!.run(ctx),
}];
