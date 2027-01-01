// The original scene drives the shipped import and keeps the existing refusal checks.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as previousScenarios } from './refused-import-says-why.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REFUSED-IMPORT-SAYS-WHY-C2',
    title: "A refused import never returns file contents",
    async run(ctx) {
      return previousScenarios[0]!.run(ctx);
    },
  },
];
