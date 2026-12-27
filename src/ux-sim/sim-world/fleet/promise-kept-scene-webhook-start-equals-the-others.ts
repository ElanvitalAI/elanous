// Exercise the original scene and every assertion it already contains.
import { simWorldScenarios as baseline } from './promise-kept-weave-start-ways-all.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-SCENE-WEBHOOK-START-EQUALS-THE-OTHERS',
    title: "Webhook starts match other weave starts",
    async run(ctx) {
      return baseline[0]!.run(ctx);
    },
  },
];
