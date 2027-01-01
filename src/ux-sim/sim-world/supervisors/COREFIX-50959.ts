import { simWorldScenarios as race } from './COREFIX-50959-RACE.js';
import { simWorldScenarios as stamp } from './COREFIX-50959-STAMP.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50959',
  title: 'Harvest ownership and ready stamp survive contention',
  async run(ctx) {
    const failures: string[] = [];
    for (const [name, scenario] of [['ownership', race[0]!], ['stamp', stamp[0]!]] as const) {
      try {
        const result = await scenario.run(ctx);
        if (!result.ok) failures.push(`${name}: ${result.diff ?? 'expected success, observed failure'}`);
      } catch (error) {
        failures.push(`${name}: expected success, observed error ${String(error)}`);
      }
    }
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
