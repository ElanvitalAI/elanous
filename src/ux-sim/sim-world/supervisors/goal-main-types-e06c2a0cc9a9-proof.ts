// Exercise the surviving recovery scenes through their real scenario entry points.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as fleet } from '../fleet/GOAL-PUSH-CHECK-SLOW-HOST-PROOF.js';
import { simWorldScenarios as ops } from '../ops/hq-load-top3-repeat.js';
import { simWorldScenarios as corefix } from './COREFIX-50682-1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-E06C2A0CC9A9-PROOF',
  title: 'Recovery scenes execute with current contracts',
  async run(ctx) {
    for (const [name, scenarios] of [['fleet', fleet], ['ops', ops], ['corefix', corefix]] as const) {
      const scenario = scenarios[0];
      if (!scenario) return simWorldFailure(`Missing ${name} scenario`);
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const outcome = await scenario.run({ ...ctx, universeRoot });
      if (!outcome.ok) return simWorldFailure(`${name}: ${outcome.diff}`, outcome.reason);
      ctx.recorder.event('recovery-scene', { name, ok: outcome.ok });
    }
    return { ok: true };
  },
}];
