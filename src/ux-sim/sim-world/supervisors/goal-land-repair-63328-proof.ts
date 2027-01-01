import { simWorldScenarios as appJobScenarios } from '../nexus/apps-job-scheduled-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...appJobScenarios[0]!,
  id: 'GOAL-LAND-REPAIR-63328-PROOF',
  title: 'Nexus runs and stops declared app jobs through the real app door',
}];
