import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { parseOpsRegistry, requireOpsReach, requireReachCheck } from '../../../kit/ops-values/index.js';
import type { SimWorldScenario } from '../types.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { checkOpsValueReach } from '../../../kit/ops-values/reach-check.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-REACH-CLASSIFICATION-COMPLETE',
  title: 'Every registered value has a reach classification',
  async run(ctx) {
    const fixture = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
      'a.yaml#local': { type: 'int', reach: 'headquarters' },
      'b.yaml#sent': { type: 'bool', reach: 'launch' },
    } });
    assert.deepEqual(requireOpsReach(fixture), [
      { key: 'a.yaml#local', reach: 'headquarters' },
      { key: 'b.yaml#sent', reach: 'launch' },
    ]);
    assert.throws(() => requireOpsReach({ ...fixture, keys: [{ ...fixture.keys[0]!, reach: undefined }] }), /a\.yaml#local/);
    assert.throws(() => requireReachCheck(fixture, fixture, ['b.yaml#sent'], ['missing.yaml#value']), /missing\.yaml#value/);
    const legacy = parseOpsRegistry({ version: 1, writers: ['OP'], keys: { 'old.yaml#limit': { type: 'int' } } });
    assert.throws(() => checkOpsValueReach(legacy, ['old.yaml#limit'], [], []), /old\.yaml#limit/);
    const split = readOpsRegistry('graphs/policies/ops-values.yaml');
    assert.ok(requireOpsReach(split).some(row => row.key === 'warm-pool-keeper.yaml#stale_hours' && row.reach === 'headquarters'));
    assert.ok(!requireOpsReach(split).some(row => row.key === 'warm-pool-keeper.yaml#lend.warm'));
    const actual = parseOpsRegistry(parse(readFileSync('graphs/policies/ops-values.yaml', 'utf8')));
    let destinations;
    try { destinations = requireOpsReach(actual); }
    catch (error) { return { ok: false, diff: `registry-reach-incomplete: ${String(error)}` }; }
    assert.equal(destinations.length, actual.keys.length);
    ctx.recorder.event('registry-reach-classified', { count: destinations.length });
    return { ok: true };
  },
}];
