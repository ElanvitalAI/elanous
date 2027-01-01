// This cell pins the existing regression scene for the same pregate fixture failure.
import { simWorldScenarios as regression } from './cause-elsewhere-6a9e407fc0.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-8C0B556450A55D146634-20921-PROOF',
    title: 'Pregate fixture includes the required policy',
    async run(ctx) {
      return regression[0].run(ctx);
    },
  },
];
