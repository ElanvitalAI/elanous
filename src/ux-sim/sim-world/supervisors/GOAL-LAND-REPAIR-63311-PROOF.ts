import { simWorldScenarios as noticeScenarios } from '../nexus/a-notice-says-it-arrived.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...noticeScenarios[0]!,
  id: 'GOAL-LAND-REPAIR-63311-PROOF',
}];
