// Done-when: Ledger-backed peers converge through trusted reads and append-only repair, with no writes on retry.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { reconcileWorkerSshMesh, type WorkerMeshExecutor } from '../../../kit/res-ops/worker-ssh-mesh.js';
import type { SimWorldScenario } from '../types.js';

export function seedMeshLedger(dir: string) {
  const ledgerPath = join(dir, 'mesh-ledger.jsonl');
  const policyFile = join(dir, 'mesh-discovery-policy.json');
  const at = '2026-12-07T00:00:00.000Z';
  recordWorldEvents([
    { host: 'worker-b', roles: ['gate'], health: 'healthy' },
    { host: 'worker-a', roles: ['gate'], health: 'healthy' },
    { host: 'down', roles: ['gate'], health: 'unhealthy' },
    { host: 'tester', roles: ['test'], health: 'healthy' },
    { host: 'hq', roles: ['gate'], health: 'healthy', hq: true },
  ].map(({ host, ...meta }) => ({
    event: 'world-actor', at, by: 'sim',
    actor: { id: 'host:' + host, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta },
  })), ledgerPath);
  // Policy host roles are migrated into the ledger (#61604); keep this two-host scene isolated.
  writeFileSync(policyFile, JSON.stringify({ hosts: {} }));
  return { ledgerPath, policyFile, now: new Date(at) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-HOST-SSH-MESH-2',
  title: 'Repair the worker SSH mesh from the ledger and verify convergence',
  async run(ctx) {
    const discovery = seedMeshLedger(ctx.universeRoot);
    const files = new Map<string, string>();
    const probes: string[] = [];
    const executor: WorkerMeshExecutor = {
      async read(host, file) { return files.get(host + ':' + file) ?? null; },
      async readKeys(host) {
        ctx.recorder.event('mesh.trusted-key-read', { host });
        return host === 'worker-a'
          ? { user: 'ssh-ed25519 AAAA', host: 'ssh-ed25519 CCCC' }
          : { user: 'ssh-ed25519 BBBB', host: 'ssh-ed25519 DDDD' };
      },
      knownHostEntries: (contents, name) => contents.split('\n').filter(line => line.startsWith(name + ' ')),
      async validateConfig() { /* This scene has no unmanaged config. */ },
      async write(host, file, expected, edit) {
        const path = host + ':' + file;
        if ((files.get(path) ?? null) !== expected) throw new Error('Concurrent mesh edit');
        files.set(path, 'append' in edit ? (expected ?? '') + edit.append : edit.replaceWithBackup);
        ctx.recorder.event('mesh.write', { host, file });
      },
      async probe(source, alias, options) {
        probes.push(source + ' ' + alias);
        ctx.recorder.event('mesh.probe', { source, alias, options });
        return options.includes('BatchMode=yes') && options.includes('StrictHostKeyChecking=yes');
      },
    };
    const policy = { roles: ['gate'] as const, user: 'runner', port: 2222, aliasPrefix: 'mesh-', identityFile: '~/.ssh/worker' };
    ctx.recorder.step('repair');
    const first = await reconcileWorkerSshMesh(policy, executor, discovery);
    ctx.recorder.step('retry');
    const second = await reconcileWorkerSshMesh(policy, executor, discovery);
    const ok = first.hosts.join(',') === 'worker-a,worker-b'
      && first.changes.length === 6 && second.changes.length === 0
      && files.get('worker-a:known_hosts') === '[worker-b]:2222 ssh-ed25519 DDDD\n'
      && files.get('worker-b:authorized_keys') === 'ssh-ed25519 AAAA elanous-worker-mesh:worker-a\n'
      && first.checks.length === 2 && first.checks.every(check => check.ok)
      && probes.join(',') === 'worker-a mesh-worker-b,worker-b mesh-worker-a,worker-a mesh-worker-b,worker-b mesh-worker-a';
    ctx.recorder.event('mesh.convergence', { ok, firstWrites: first.changes.length, retryWrites: second.changes.length });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ first, second, probes }) };
  },
}];
