import { simWorldScenarios as desktop } from '../desktop/site-password-changed-in-the-app-1-rest-open.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64744-PROOF',
  title: 'Pending site password survives separate processes',
  run: desktop[0]!.run,
}];
