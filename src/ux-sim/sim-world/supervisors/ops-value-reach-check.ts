// Partial evidence: metadata parsing and the known carried values, not the full cell contract.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { requireLaunchReach, requireOpsReach } from '../../../kit/ops-values/index.js';
import { LAUNCH_VALUE_KEYS } from '../../../agent-mission/launch-env.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-REACH-CHECK', title: 'Operating value reach classification',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'reach'); mkdirSync(dir, { recursive: true });
    const file = join(dir, 'ops-values.yaml');
    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#limit: { type: int, reach: unknown }\n');
    let error = '';
    try { readOpsRegistry(file); } catch (e) { error = String(e); }
    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#missing: { type: int }\n');
    let missingError = '';
    try { requireOpsReach(readOpsRegistry(file)); } catch (e) { missingError = String(e); }
    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#unsent: { type: int, reach: launch }\n');
    let unsentError = '';
    try { requireLaunchReach(readOpsRegistry(file), LAUNCH_VALUE_KEYS); } catch (e) { unsentError = String(e); }
    const reg = readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml'));
    let launchError = '';
    try { requireLaunchReach(reg, LAUNCH_VALUE_KEYS); } catch (e) { launchError = String(e); }
    const keys = ['work-limits.yaml#body_wall_min', 'work-limits.yaml#command_default_sec', 'work-limits.yaml#command_max_sec', 'work-limits.yaml#command_silent_sec', 'work-limits.yaml#batch_long_percent', 'work-limits.yaml#batch_memory_floor_mb', 'mission-push-scope.yaml#enabled'];
    const missing = keys.filter(key => reg.keys.find(row => row.pattern === key)?.reach !== 'launch');
    const green = reg.keys.filter(row => row.file === 'green-command.yaml');
    const land = reg.keys.filter(row => row.file === 'land-train.yaml');
    const watch = reg.keys.filter(row => row.file === 'director-catch.yaml');
    const wrongHq = [...green, ...land, ...watch].filter(row => row.reach !== 'headquarters').map(row => row.pattern);
    ctx.recorder.event('partial-reach', { missing, wrongHq, invalidNamed: error.includes('fake.yaml#limit') });
    const problems = [...missing.map(key => `missing launch reach: ${key}`), ...wrongHq.map(key => `missing headquarters reach: ${key}`), ...(green.length !== 46 ? ['green-command.yaml row count changed'] : []), ...(land.length !== 40 ? ['land-train.yaml row count changed'] : []), ...(watch.length !== 29 ? ['director-catch.yaml row count changed'] : []), ...(!error.includes('fake.yaml#limit') ? ['invalid reach was not refused by name'] : []), ...(!missingError.includes('fake.yaml#missing') ? ['unclassified value was not refused by name'] : [])];
    if (launchError) problems.push(launchError);
    if (!unsentError.includes('fake.yaml#unsent')) problems.push('unlisted launch value was not refused by name');
    return problems.length ? { ok: false, diff: problems.join('; ') } : { ok: true };
  },
}];
