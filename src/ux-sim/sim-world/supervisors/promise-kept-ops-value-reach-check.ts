import assert from 'node:assert/strict';
import { join } from 'node:path';
import { LAUNCH_VALUE_KEYS } from '../../../agent-mission/launch-env.js';
import { requireLaunchReach, requireOpsReach } from '../../../kit/ops-values/index.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { simWorldScenarios as existing } from './ops-value-reach-check.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-OPS-VALUE-REACH-CHECK',
  title: 'All registered ops values declare reach and launch values reach empty-ledger bodies',
  async run(ctx) {
    const base = existing.find(s => s.id === 'OPS-VALUE-REACH-CHECK');
    if (!base) return { ok: false, diff: 'missing base scenario OPS-VALUE-REACH-CHECK' };
    const baseResult = await base.run(ctx);
    if (!baseResult.ok) return baseResult;

    const reg = readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml'));
    requireOpsReach(reg);
    requireLaunchReach(reg, LAUNCH_VALUE_KEYS);
    assert.ok(reg.keys.length > 0, 'real registry must not be empty');
    assert.ok(reg.keys.every(row => row.reach === 'headquarters' || row.reach === 'launch' || row.reach === 'body'), 'every registered key must declare reach');
    assert.ok(resolveAlwaysRatchetTests(process.cwd()).includes('scripts/ratchets/ops-value-reach.test.ts'), 'ops-value-reach.test.ts must be in always-ratchets');

    ctx.recorder.event('promise-kept-ops-value-reach-check', {
      totalKeys: reg.keys.length,
      launchKeys: reg.keys.filter(row => row.reach === 'launch').length,
      hqKeys: reg.keys.filter(row => row.reach === 'headquarters').length,
    });
    return { ok: true };
  },
}];
