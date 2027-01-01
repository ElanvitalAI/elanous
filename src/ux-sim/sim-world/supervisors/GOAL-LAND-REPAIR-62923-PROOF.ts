import { simWorldScenarios as desktopScenarios } from '../desktop/playbook-keys-for-each-system.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62923-PROOF',
  title: 'System shortcuts survive the playbook runner changes',
  run: desktopScenarios[0]!.run,
}];
