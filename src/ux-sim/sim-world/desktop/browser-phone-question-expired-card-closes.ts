import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as expiry } from './browser-phone-question-expired-card-closes-rest-u1.js';
import { simWorldScenarios as race } from './browser-phone-question-expired-card-closes-rest-e1.js';

/** Exercise the expiry, app-end and racing-tap paths in isolated universes. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PHONE-QUESTION-EXPIRED-CARD-CLOSES',
  title: 'A phone question closes when its app ends or its time runs out',
  async run(ctx) {
    const failures: string[] = [];
    for (const scenario of [...expiry, ...race]) {
      const result = await scenario.run({ ...ctx, scenarioId: scenario.id, universeRoot: join(ctx.universeRoot, scenario.id) });
      if (!result.ok) failures.push(`${scenario.id}: ${result.diff ?? 'failed'}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
