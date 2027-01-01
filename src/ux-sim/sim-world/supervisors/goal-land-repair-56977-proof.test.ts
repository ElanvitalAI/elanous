import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import type { SshPort } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';

test('fixed-kit repairs both missing origin remote and missing node_modules on the selected checkout in one sweep, and product repair clears proof-only', async () => {
  const home = mkdtempSync(join(tmpdir(), 'repair-56977-'));
  try {
    const checkout = join(home, 'second'), bin = join(home, '.bun/bin');
    mkdirSync(checkout, { recursive: true });
    mkdirSync(bin, { recursive: true });
    expect(spawnSync('git', ['init', '-q', checkout]).status).toBe(0);
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\n[ "$1" = install ] && [ "$2" = --frozen-lockfile ] || exit 1\nmkdir -p node_modules\n', { mode: 0o755 });
    const ssh: SshPort = async (_host, script) => {
      const r = spawnSync('sh', ['-c', script], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 1 };
    };
    const policy = { ...loadReadinessPolicy(), repoPaths: ['first', 'second'] };
    const apply = liveApply(policy, ssh);
    const host: HostFact = { host: 'worker', roles: ['gate'], tags: ['billing:fixed'], state: 'active', source: 'ledger', paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null };
    expect(await apply('fixed-kit', host, ['work_tree', 'node_modules'])).toBe(true);
    const origin = spawnSync('git', ['-C', checkout, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
    expect(origin.status).toBe(0);
    expect(origin.stdout.trim()).not.toBe('');
    expect(origin.stdout.trim()).not.toBe('unknown');
    expect(existsSync(join(checkout, 'node_modules'))).toBe(true);
    expect(existsSync(join(home, 'first'))).toBe(false);

    const train = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const facts: ProofFacts = { ...train.proofOnly!, kinds: train.systemLands!.kinds, body: '', names: ['LAND-REPAIR-56977'], cells: [{ id: 'LAND-REPAIR-56977', kind: 'code', owner: 'TC' }] };
    const proof = { path: 'src/ux-sim/sim-world/supervisors/goal-land-repair-56977-proof.test.ts', removed: '0' };
    expect(proofOnly([proof], facts)?.cell).toBe('LAND-REPAIR-56977');
    expect(proofOnly([proof, { path: 'src/kit/host-readiness/normalize.ts', removed: '0' }], facts)).toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
