// Proof scene for LAND-REPAIR-57588: ops-values reach classification and launch propagation on the real registry and launchEnv entrypoint.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAUNCH_VALUE_KEYS, launchEnv } from '../../../agent-mission/launch-env.js';
import { requireLaunchReach, requireOpsReach } from '../../../kit/ops-values/index.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { WORK_LIMIT_KEYS, workLimits } from '../../../worker/work-limits.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57588-PROOF',
  title: 'Ops-value reach classification and launch propagation on the real registry',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'reach-proof');
    mkdirSync(dir, { recursive: true });
    const regFile = join(dir, 'ops-values.yaml');

    writeFileSync(regFile, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#limit: { type: int, reach: unknown }\n');
    let invalidReachErr = '';
    try { readOpsRegistry(regFile); } catch (e) { invalidReachErr = String(e); }

    writeFileSync(regFile, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#missing: { type: int }\n');
    let missingReachErr = '';
    try { requireOpsReach(readOpsRegistry(regFile)); } catch (e) { missingReachErr = String(e); }

    writeFileSync(regFile, 'version: 1\nwriters: [OP]\nkeys:\n  fake.yaml#unsent: { type: int, reach: launch }\n');
    let unsentLaunchErr = '';
    try { requireLaunchReach(readOpsRegistry(regFile), LAUNCH_VALUE_KEYS); } catch (e) { unsentLaunchErr = String(e); }

    const realReg = readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml'));
    let realLaunchErr = '';
    try { requireLaunchReach(realReg, LAUNCH_VALUE_KEYS); } catch (e) { realLaunchErr = String(e); }

    const expectedLaunchKeys = [...WORK_LIMIT_KEYS.map(k => `work-limits.yaml#${k}`), 'mission-push-scope.yaml#enabled'];
    const missingLaunch = expectedLaunchKeys.filter(k => realReg.keys.find(r => r.pattern === k)?.reach !== 'launch');

    const hqFiles = ['green-command.yaml', 'land-train.yaml', 'director-catch.yaml'];
    const hqRows = realReg.keys.filter(r => hqFiles.includes(r.file));
    const wrongHq = hqRows.filter(r => r.reach !== 'headquarters').map(r => r.pattern);

    const env = launchEnv(dir);
    const received = workLimits(env, join(dir, 'missing-ledger-host'));

    ctx.recorder.event('ops-value-reach-proof', {
      missingLaunch,
      wrongHq,
      hqCount: hqRows.length,
      receivedKeys: Object.keys(received).length,
      invalidNamed: invalidReachErr.includes('fake.yaml#limit'),
      missingNamed: missingReachErr.includes('fake.yaml#missing'),
      unsentNamed: unsentLaunchErr.includes('fake.yaml#unsent'),
    });

    const problems = [
      ...missingLaunch.map(k => `missing launch reach: ${k}`),
      ...wrongHq.map(k => `wrong headquarters reach: ${k}`),
      ...(hqRows.length === 0 ? ['expected headquarters rows in real registry'] : []),
      ...(realLaunchErr ? [realLaunchErr] : []),
      ...(!invalidReachErr.includes('fake.yaml#limit') ? ['invalid reach not named'] : []),
      ...(!missingReachErr.includes('fake.yaml#missing') ? ['missing reach not named'] : []),
      ...(!unsentLaunchErr.includes('fake.yaml#unsent') ? ['unsent launch key not named'] : []),
    ];
    return problems.length ? { ok: false, diff: problems.join('; ') } : { ok: true };
  },
}];
