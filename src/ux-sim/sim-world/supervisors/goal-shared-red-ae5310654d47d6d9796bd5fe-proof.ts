import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { requireReachCheck } from '../../../kit/ops-values/index.js';
import { checkOpsValueReach } from '../../../kit/ops-values/reach-check.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-AE5310654D47D6D9796BD5FE-PROOF',
  title: 'Newly registered values declare reach',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'reach-proof');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'ops-values.yaml');
    const unrelated = join(dir, 'unrelated.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const prefix = 'version: 1\nwriters: [OP]\nkeys:\n  legacy.yaml#old: { type: int }\n';
    writeFileSync(file, prefix);
    const previous = readOpsRegistry(file);
    writeFileSync(file, prefix + '  new.yaml#value: { type: int }\n');
    const missing = readOpsRegistry(file);
    assert.throws(() => requireReachCheck(missing, previous, [], []), /missing reach: new\.yaml#value/);
    assert.throws(() => checkOpsValueReach(missing, ['legacy.yaml#old'], [], []), /missing reach: new\.yaml#value/);
    writeFileSync(file, prefix + '  new.yaml#value: { type: int, reach: headquarters }\n');
    const repaired = readOpsRegistry(file);
    assert.doesNotThrow(() => requireReachCheck(repaired, previous, [], []));
    assert.doesNotThrow(() => checkOpsValueReach(repaired, ['legacy.yaml#old'], [], []));
    assert.equal(repaired.keys.find(row => row.pattern === 'new.yaml#value')?.reach, 'headquarters');
    assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated pull request change\n');
    ctx.recorder.event('reach-checked', { refused: 'new.yaml#value', accepted: 'headquarters' });
    return { ok: true };
  },
}];
