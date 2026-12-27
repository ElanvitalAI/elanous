import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadOpsRegistry, resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { combineOpsRegistry } from '../../../kit/ops-values/registry.js';
import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50003-PROOF', title: 'Owner fragments preserve registrations and reject collisions',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'policies');
    const path = join(dir, 'ops-values.yaml'); const pieces = join(dir, 'ops-values');
    mkdirSync(pieces, { recursive: true });
    const header = 'version: 1\nwriters: [OP]\n';
    const row = '  fleet-conductor.yaml#limit: { type: int, min: 1, max: 10, owner: TC }\n';
    const old = combineOpsRegistry(header + 'keys:\n' + row, 'ops-values.yaml', []);
    writeFileSync(path, header + 'keys: {}\n');
    const piece = join(pieces, 'fleet-conductor.yaml');
    writeFileSync(piece, 'keys:\n' + row);
    resetOpsValuesMemo();
    assert.deepEqual(loadOpsRegistry(path).reg, old);
    writeFileSync(piece, 'keys:\n' + row.replace('max: 10', 'max: 20'));
    assert.equal(loadOpsRegistry(path).reg?.keys[0]?.max, 20);
    writeFileSync(path, header + 'keys:\n' + row);
    assert.match(loadOpsRegistry(path).error ?? '', /duplicate/);
    // Exercise the shipped fragments and ratchet, not a second implementation of either.
    const source = join(import.meta.dir, '../../../../graphs/policies');
    const repo = join(ctx.universeRoot, 'repo');
    const policies = join(repo, 'graphs/policies');
    const fragmentDir = join(policies, 'ops-values');
    mkdirSync(fragmentDir, { recursive: true });
    for (const name of ['ops-values.yaml', 'fleet-conductor.yaml', 'fleet-spot-kpi.yaml']) {
      copyFileSync(join(source, name), join(policies, name));
    }
    for (const name of ['fleet-conductor.yaml', 'fleet-spot-kpi.yaml']) {
      copyFileSync(join(source, 'ops-values', name), join(fragmentDir, name));
    }
    const shipped = loadOpsRegistry(join(policies, 'ops-values.yaml')).reg;
    assert.equal(shipped?.keys.find(k => k.pattern === 'fleet-conductor.yaml#proof_only_refusals_max')?.max, 10);
    assert.equal(shipped?.keys.find(k => k.pattern === 'fleet-spot-kpi.yaml#short_hours')?.max, 24);
    const legacy = readFileSync(join(policies, 'ops-values.yaml'), 'utf8');
    assert.ok(!legacy.includes('fleet-conductor.yaml#proof_only_refusals_max'));
    assert.ok(!legacy.includes('fleet-spot-kpi.yaml#short_hours'));
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Simulation', '-c', 'user.email=simulation', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'pipe' });
    git('init', '-q'); git('add', 'graphs'); git('commit', '-qm', 'base');
    const policy = join(policies, 'fleet-conductor.yaml');
    const original = readFileSync(policy, 'utf8');
    assert.match(original, /proof_only_refusals_max:\s*\d+/);
    writeFileSync(policy, original.replace(/(proof_only_refusals_max:\s*)\d+/, '$1999'));
    const messages: string[] = [];
    assert.equal(runOpsValuesGate({ cwd: repo, base: 'HEAD', prBody: '', log: line => messages.push(line) }), 1);
    assert.ok(messages.some(line => line.includes('fleet-conductor.yaml#proof_only_refusals_max')));
    ctx.recorder.event('ops-values.owner-fragments', { preserved: true, editObserved: true, duplicateRejected: true, movedDefaultRejected: true });
    resetOpsValuesMemo();
    return { ok: true };
  },
}];
