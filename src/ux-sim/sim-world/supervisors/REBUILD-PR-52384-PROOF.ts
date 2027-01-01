import { simWorldScenarios as one } from './COREFIX-50570-1.js';
import { simWorldScenarios as two } from './COREFIX-50570-2.js';
import { simWorldScenarios as three } from './COREFIX-50570-3.js';
import { simWorldScenarios as four } from './COREFIX-50570-4.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-52384-PROOF',
  title: 'Core review boundaries for fleet slots and body costs',
  async run(ctx) {
    for (const scenario of [...one, ...two, ...three, ...four]) {
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
