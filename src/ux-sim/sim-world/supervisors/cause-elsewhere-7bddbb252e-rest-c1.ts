// Proof of the available live-picture freshness and policy-consumer behavior.
// PR #65410's unavailable head cannot be used to infer additional requirements.
import { simWorldScenarios as freshness } from './cause-elsewhere-7bddbb252e-rest-u1.js';
import { simWorldScenarios as consumers } from './cause-elsewhere-7bddbb252e-rest-e1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-65410-PROOF',
  title: 'Live-picture freshness and existing policy consumer boundaries',
  async run(ctx) {
    ctx.readProduct('src/rtcu/multi-os/live-pictures.ts');
    for (const scenario of [...freshness, ...consumers]) {
      const result = await scenario.run(ctx);
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
