// Partial reach evidence: an unregistered remote body read is refused by name.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { requireReachCheck } from '../../../kit/ops-values/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-REACH-CHECK-REST-REMAINING-REST-U1-REST-REMAINING',
  title: 'Remote body refuses an unregistered operating value',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'registry');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'ops-values.yaml');
    writeFileSync(file, 'version: 1\nwriters: [OP]\nkeys: {}\n');
    const registry = readOpsRegistry(file);
    const actual = readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml'));
    if (actual.keys.find(row => row.pattern === 'grid-green-measure.yaml#list_cells')?.reach !== 'headquarters') {
      return simWorldFailure('grid list size has no headquarters reach', 'grid list size has no headquarters reach');
    }
    let error = '';
    try { requireReachCheck(registry, registry, [], ['unknown.yaml#limit']); }
    catch (e) { error = String(e); }
    ctx.recorder.event('remote-unregistered-read', { error });
    return error.includes('unknown.yaml#limit') ? { ok: true } : simWorldFailure('unregistered body read not refused by name', 'unregistered body read not refused by name');
  },
}];
