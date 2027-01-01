import { join } from 'node:path';
import { simWorldScenarios as selection } from './host-literal-count-metric-rest-c2-rest-remaining.js';
import { simWorldScenarios as original } from './host-literal-count-metric-rest-c1.js';
import { simWorldScenarios as preflightEdge } from './host-literal-count-metric-rest-c1-rest-preflight-compatibility-rest-e1-rest-e1.js';
import { simWorldScenarios as preflight } from './host-literal-count-metric-rest-c1-rest-preflight-compatibility-rest-e1-rest-u1.js';
import { simWorldScenarios as compatibility } from './host-literal-count-metric-rest-c1-rest-remaining-rest-remaining-rest-e1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63444-PROOF',
  title: 'Recorded host choices and host literal metric boundaries',
  async run(ctx) {
    for (const [name, scenarios] of [
      ['selection', selection], ['original', original], ['preflight-edge', preflightEdge],
      ['preflight', preflight], ['compatibility', compatibility],
    ] as const) {
      const scenario = scenarios[0];
      if (!scenario) return simWorldFailure(`Missing ${name} scenario`);
      const result = await scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, name) });
      if (!result.ok) return simWorldFailure(`${name}: ${result.diff}`);
    }
    return { ok: true };
  },
}];
