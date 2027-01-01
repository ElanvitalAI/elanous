// Pin the already delivered reach checks using a synthetic on-disk registry.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { requireLaunchReach, requireOpsReach } from '../../../kit/ops-values/index.js';
import { LAUNCH_VALUE_KEYS } from '../../../agent-mission/launch-env.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-REACH-CHECK-REST-REMAINING-REST-E1',
  title: 'Existing operating value reach checks remain unchanged',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'reach-regression');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'ops-values.yaml');
    const read = (rows: string) => {
      writeFileSync(file, `version: 1\nwriters: [OP]\nkeys:\n${rows}`);
      return readOpsRegistry(file);
    };
    const errorOf = (fn: () => void): string => {
      try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); }
    };
    const valid = read('  fake.yaml#local: { type: int, reach: headquarters }\n  fake.yaml#sent: { type: int, reach: launch }\n');
    const validError = errorOf(() => { requireOpsReach(valid); requireLaunchReach(valid, ['fake.yaml#sent']); });
    const missing = read('  fake.yaml#missing: { type: int }\n');
    const missingError = errorOf(() => requireOpsReach(missing));
    const unsent = read('  fake.yaml#unsent: { type: int, reach: launch }\n');
    const unsentError = errorOf(() => requireLaunchReach(unsent, []));
    const invalidError = errorOf(() => { read('  fake.yaml#bad: { type: int, reach: unknown }\n'); });
    const actual = readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml'));
    const actualLaunchError = errorOf(() => requireLaunchReach(actual, LAUNCH_VALUE_KEYS));
    const repeatedLaunchError = errorOf(() => requireLaunchReach(actual, LAUNCH_VALUE_KEYS));
    const problems: string[] = [];
    if (actualLaunchError !== '' || repeatedLaunchError !== '') problems.push(`actual launch values refused: ${actualLaunchError}; repeat: ${repeatedLaunchError}`);
    if (!actual.keys.some(row => row.reach === 'launch')) problems.push('actual registry has no launch-classified values');
    if (validError !== '') problems.push(`valid reach refused: ${validError}`);
    if (valid.keys[0]?.reach !== 'headquarters' || valid.keys[1]?.reach !== 'launch') problems.push('valid reach classifications changed');
    if (missingError !== 'ops-values.yaml: missing reach: fake.yaml#missing') problems.push(`missing reach: ${missingError}`);
    if (unsentError !== 'ops-values.yaml: launch values not carried: fake.yaml#unsent') problems.push(`unsent reach: ${unsentError}`);
    if (invalidError !== 'ops-values.yaml: keys.fake.yaml#bad.reach must be headquarters or launch') problems.push(`invalid reach: ${invalidError}`);
    ctx.recorder.event('reach-regression', { validError, missingError, unsentError, invalidError });
    return problems.length ? { ok: false, diff: problems.join('; ') } : { ok: true };
  },
}];
