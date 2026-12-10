// DESIGN-ORGAN-V0-3 — Per-slug `elan-organ/design-organ-v0` scene entry delegating to `design-organ-v0-tick.ts`.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as tickScenarios } from './design-organ-v0-tick.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-ORGAN-V0',
    title: 'Five seeds confirm design organ formation, captain decomposition, and dissolution',
    async run(ctx) {
      return tickScenarios[0]!.run(ctx);
    },
  },
];
