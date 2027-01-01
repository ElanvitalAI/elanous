import { strict as assert } from 'node:assert';
import { parseOpsRegistry } from '../../../kit/ops-values/index.js';
import { checkOpsValueReach } from '../../../kit/ops-values/reach-check.js';
import { assertLaunchPropagation } from '../../../../scripts/ratchets/ops-value-reach-fixture.js';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-REACH-CHECK-REST-REMAINING-REST-C1',
  title: 'Remote readers refuse unclassified operating values',
  async run(ctx) {
    const registry = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
      'prior.yaml#unknown': { type: 'int' },
      'body.yaml#sent': { type: 'int', reach: 'launch' },
      'hq.yaml#local': { type: 'int', reach: 'headquarters' },
    } });
    const baseline = ['prior.yaml#unknown'];
    const classified = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
      'body.yaml#sent': { type: 'int', reach: 'launch' },
      'hq.yaml#local': { type: 'int', reach: 'headquarters' },
    } });
    assert.throws(() => checkOpsValueReach(registry, baseline, ['body.yaml#sent'], ['prior.yaml#unknown']), /prior\.yaml#unknown/);
    assert.throws(() => checkOpsValueReach(classified, [], ['body.yaml#sent'], ['hq.yaml#local']), /hq\.yaml#local/);
    assert.throws(() => checkOpsValueReach(registry, baseline, ['body.yaml#sent'], ['body.yaml#sent']), /prior\.yaml#unknown/);
    assert.ok(resolveAlwaysRatchetTests(process.cwd()).includes('scripts/ratchets/ops-value-reach.test.ts'));
    assertLaunchPropagation(ctx.universeRoot);
    ctx.recorder.event('unclassified-remote-read-refused', { key: 'prior.yaml#unknown' });
    return { ok: true };
  },
}];
