import { simWorldScenarios as desktopScenarios } from '../desktop/powershell-gate-approval-cases.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62754-PROOF',
  title: 'Windows destructive commands ask while quoted text stays inert',
  async run(ctx) {
    return desktopScenarios[0]!.run(ctx);
  },
}];
