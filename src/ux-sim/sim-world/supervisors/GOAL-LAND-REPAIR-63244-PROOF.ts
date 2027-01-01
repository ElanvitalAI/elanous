import { simWorldScenarios as appScenarios } from '../pwa/apps-log-fix-this-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63244-PROOF',
  title: 'An app error becomes a draft without being sent',
  run: appScenarios[0]!.run,
}];
