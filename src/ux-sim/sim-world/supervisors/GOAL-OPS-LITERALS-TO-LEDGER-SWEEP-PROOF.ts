import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPolicyConstantsGate, scanRepoInventory } from '../../../../scripts/ratchets/policy-constants.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OPS-LITERALS-TO-LEDGER-SWEEP-PROOF',
  title: 'The policy ratchet refuses new camelCase operating literals and inventories duplicates',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'policy-ratchet');
    const src = join(root, 'src', 'worker');
    const baseline = join(root, 'scripts', 'ratchets');
    mkdirSync(src, { recursive: true });
    mkdirSync(baseline, { recursive: true });
    writeFileSync(join(baseline, 'policy-constants.baseline.json'), '{"threshold":{},"place":{}}\n');
    const file = join(src, 'limits.ts');
    const runGate = () => {
      const errors: string[] = [];
      const rc = runPolicyConstantsGate({ cwd: root, log: () => {}, error: message => errors.push(message) });
      return { rc, errors };
    };

    writeFileSync(file, '');
    const empty = runGate();
    assert.equal(empty.rc, 0);
    assert.deepEqual(scanRepoInventory(root), []);
    writeFileSync(file, '\nconst timeoutMs = 7;\nconst timeoutMs = 7;\nconst targetHost = "msb1";\n');
    const inventory = scanRepoInventory(root);
    assert.deepEqual(inventory, [
      { file: 'src/worker/limits.ts', line: 2, kind: 'threshold', text: 'const timeoutMs = 7;' },
      { file: 'src/worker/limits.ts', line: 3, kind: 'threshold', text: 'const timeoutMs = 7;' },
      { file: 'src/worker/limits.ts', line: 4, kind: 'place', text: 'const targetHost = "msb1";' },
    ]);
    const rejected = runGate();
    assert.equal(rejected.rc, 1);
    assert.match(rejected.errors.join('\n'), /src\/worker\/limits\.ts: threshold 2 > 0/);
    assert.match(rejected.errors.join('\n'), /src\/worker\/limits\.ts: place 1 > 0/);
    assert.deepEqual(runGate(), rejected);
    writeFileSync(file, '');
    assert.equal(runGate().rc, 0);
    ctx.recorder.event('policy-ratchet', { empty: empty.rc, rejected: rejected.rc, inventory });
    return { ok: true };
  },
}];
