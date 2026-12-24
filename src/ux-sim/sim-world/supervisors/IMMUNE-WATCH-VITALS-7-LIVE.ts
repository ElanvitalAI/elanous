import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { proveWatchVitals } from './immune-watch-vitals.js';
import { simWorldScenarios as escalation } from './IMMUNE-ESCALATION-FIELD-FIRST.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-WATCH-VITALS-7-LIVE',
  title: 'WATCH vitals and immune recovery',
  engines: ['graph'],
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'watch');
      mkdirSync(root, { recursive: true });
      await proveWatchVitals(root);
      for (const scene of [escalation[0]!]) {
        const universeRoot = join(ctx.universeRoot, scene.id);
        mkdirSync(universeRoot, { recursive: true });
        const result = await scene.run({ ...ctx, universeRoot });
        if (!result.ok) return simWorldFailure(`Nested scene ${scene.id} failed`, JSON.stringify(result));
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure('WATCH immune proof failed', String(error));
    }
  },
}];
