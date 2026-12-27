// The contract scene composes the independently pinned captain scenarios in isolated universes.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as c1 } from './captain-makes-elans-rest-c1.js';
import { simWorldScenarios as c2 } from './captain-makes-elans-rest-c2.js';
import { simWorldScenarios as c3 } from './captain-makes-elans-rest-c3.js';
import { simWorldScenarios as c4 } from './captain-makes-elans-rest-c4.js';
import { simWorldScenarios as e1 } from './captain-makes-elans-rest-e1.js';
import { simWorldScenarios as e2 } from './grid-remembers-once.js';
import { simWorldScenarios as u1 } from './captain-makes-elans-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MAKES-ELANS',
  title: 'Captain makes, joins, remembers and rests Elans',
  async run(ctx) {
    const cases = [
      ['C1', c1[0]!, ctx.seed], ['C2', c2[0]!, ctx.seed], ['C3', c3[0]!, ctx.seed],
      ['C4', c4[0]!, ctx.seed], ['E1', e1[0]!, ctx.seed], ['E2', e2[0]!, ctx.seed],
      ['U1-seed-1', u1[0]!, 1], ['U1-seed-2', u1[0]!, 2],
    ] as const;
    for (const [name, scenario, seed] of cases) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot, seed });
      if (!result.ok) return simWorldFailure(`${name} failed`, JSON.stringify(result));
      ctx.recorder.event('captain-makes-elans.case', { name, scenario: scenario.id, seed });
    }
    return { ok: true };
  },
}];
