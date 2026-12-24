import { join } from 'node:path';
import { createShardCarry, type CarryCar } from '../../../land-graph/no-spin/verdict-carry.js';
import { loadNoSpinPolicy } from '../../../land-graph/no-spin/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-SHARD-CARRY-DROPS-AFTER-RED',
  title: 'A measured red ends an older green for the same cars',
  async run(ctx) {
    const file = join(ctx.universeRoot, `carry-${ctx.seed}.json`);
    const options = { file, policy: () => loadNoSpinPolicy().carry, sameIdentity: () => false, baseChanged: () => [] };
    const carry = createShardCarry(options);
    const a: CarryCar[] = [{ pr: 1, head: 'head-a', files: ['src/a.ts'] }];
    const b: CarryCar[] = [{ pr: 2, head: 'head-b', files: ['src/b.ts'] }];
    const record = (cars: CarryCar[], verdict: string) => carry.record('tsc', 'main', 'commit', cars, { verdict, detail: verdict }, 100);
    const lookup = (c: typeof carry, cars: CarryCar[]) => c.lookup('tsc', 'main', cars, 101)?.row.verdict ?? null;
    const failures: string[] = [];
    const check = (part: string, label: string, actual: string | null, expected: string | null) => {
      if (actual !== expected) failures.push(`${part}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    record(a, 'green');
    record(b, 'green');
    record(a, 'unmeasured');
    check('E1', 'unmeasured run retains green', lookup(carry, a), 'green');
    record(a, 'unknown');
    check('E1', 'unknown run retains green', lookup(carry, a), 'green');
    record(b, 'red');
    check('E1', 'red for other cars retains green', lookup(carry, a), 'green');
    record(b, 'green');
    record(a, 'red');
    check('C1', 'red removes same-car green', lookup(carry, a), null);
    check('E1', 'other cars remain green', lookup(carry, b), 'green');
    const reopened = createShardCarry(options);
    check('U1', 'next train after reopening sees no same-car green', lookup(reopened, a), null);
    check('E1', 'other cars remain green after reopening', lookup(reopened, b), 'green');
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
