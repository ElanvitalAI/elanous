import { simWorldScenarios as appScenarios } from '../pwa/apps-log-fix-this.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63272-PROOF',
  title: 'App logs open an unsent repair draft',
  run: appScenarios[0]!.run,
}];
