// The original fleet scene drives the Nexus and all other start paths, compares
// normalized persisted records, and checks that an unknown route changes nothing.
import { simWorldScenarios as parity } from '../fleet/promise-kept-weave-start-ways-all.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-SCENE-WEBHOOK-START-EQUALS-THE-OTHERS',
  title: 'Webhook and other starts preserve the same execution record',
  async run(ctx) {
    return parity[0]!.run(ctx);
  },
}];
