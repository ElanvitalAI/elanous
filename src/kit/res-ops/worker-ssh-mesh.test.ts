import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedMeshLedger } from '../../ux-sim/sim-world/fleet/worker-ssh-mesh.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { readResOpsLedger } from './actor-ledger.js';
import { isSharedMeshCheckArgv, reconcileWorkerSshMesh, runSharedMeshCheck, sanitizeMeshCheckArgs, type WorkerMeshExecutor } from './worker-ssh-mesh.js';

const policy = { roles: ['gate'] as const, user: 'runner', port: 2222, aliasPrefix: 'mesh-', identityFile: '~/.ssh/worker' };
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('repairs ledger peers with policy settings and has an unchanged second pass', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-ssh-mesh-'));
  dirs.push(dir);
  const discovery = seedMeshLedger(dir);
  const original = '# personal settings\nHost personal\n  User owner\n';
  const files = new Map([['worker-a:config', original], ['worker-a:authorized_keys', '# existing']]);
  const backups: string[] = [];
  const keyReads: string[] = [];
  const probes: unknown[] = [];
  const executor: WorkerMeshExecutor = {
    async read(host, file) { return files.get(host + ':' + file) ?? null; },
    async readKeys(host, settings) {
      expect(settings.identityFile).toBe('~/.ssh/worker');
      keyReads.push(host);
      return host === 'worker-a'
        ? { user: 'ssh-ed25519 AAAA alice', host: 'ssh-ed25519 CCCC' }
        : { user: 'ssh-ed25519 BBBB bob', host: 'ssh-ed25519 DDDD' };
    },
    knownHostEntries(contents, name) {
      return contents.split('\n').filter(line => line.startsWith(name + ' '));
    },
    async validateConfig(_host, unmanaged, _candidate, aliases) {
      if (aliases.some(alias => unmanaged.includes('Host ' + alias))) throw new Error('alias is owned outside the mesh');
    },
    async write(host, file, expected, edit) {
      const path = host + ':' + file;
      expect(files.get(path) ?? null).toBe(expected);
      if ('append' in edit) files.set(path, (expected ?? '') + edit.append);
      else {
        if (expected !== null) backups.push(expected);
        files.set(path, edit.replaceWithBackup);
      }
    },
    async probe(source, alias, options) { probes.push([source, alias, ...options]); return true; },
  };

  files.set('worker-b:config', 'Host mesh-worker-a\n  HostName elsewhere\n');
  await expect(reconcileWorkerSshMesh(policy, executor, discovery)).rejects.toThrow(/outside the mesh/);
  expect(files.size).toBe(3);
  expect(backups).toEqual([]);
  files.delete('worker-b:config');
  files.set('worker-a:known_hosts', '[worker-b]:2222 ssh-ed25519 ZZZZ\n');
  const conflicted = new Map(files);
  await expect(reconcileWorkerSshMesh(policy, executor, discovery)).rejects.toThrow(/Conflicting known_hosts/);
  expect(files).toEqual(conflicted);
  files.delete('worker-a:known_hosts');
  keyReads.length = 0;

  const first = await reconcileWorkerSshMesh(policy, executor, discovery);
  expect(first.hosts).toEqual(['worker-a', 'worker-b']);
  expect(keyReads).toEqual(['worker-a', 'worker-b']);
  expect(first.changes).toHaveLength(6);
  expect(files.get('worker-a:authorized_keys')).toBe('# existing\nssh-ed25519 BBBB elanous-worker-mesh:worker-b\n');
  expect(files.get('worker-a:known_hosts')).toBe('[worker-b]:2222 ssh-ed25519 DDDD\n');
  expect(files.get('worker-a:config')).toContain(original);
  expect(files.get('worker-a:config')).toContain('Host mesh-worker-b\n  HostName worker-b\n  User runner\n  Port 2222\n  IdentityFile ~/.ssh/worker\n');
  expect(backups).toEqual([original]);
  expect(first.checks).toEqual([
    { source: 'worker-a', target: 'worker-b', ok: true },
    { source: 'worker-b', target: 'worker-a', ok: true },
  ]);
  expect(probes).toEqual([
    ['worker-a', 'mesh-worker-b', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'],
    ['worker-b', 'mesh-worker-a', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'],
  ]);
  const snapshot = new Map(files);
  expect((await reconcileWorkerSshMesh(policy, executor, discovery)).changes).toEqual([]);
  expect(files).toEqual(snapshot);
  expect(backups).toEqual([original]);

  const managed = files.get('worker-a:config')!;
  const tail = 'Host other\n  User preserve\n';
  files.set('worker-a:config', managed + tail);
  const updated = await reconcileWorkerSshMesh({ ...policy, user: 'new-runner' }, executor, discovery);
  expect(updated.changes).toEqual([{ host: 'worker-a', file: 'config' }, { host: 'worker-b', file: 'config' }]);
  expect(files.get('worker-a:config')).toBe(managed.replace('User runner', 'User new-runner') + tail);
  expect(backups[1]).toBe(managed + tail);
});

test('YAML argv names the shared mesh check only through the installed res mesh-check door', () => {
  expect(isSharedMeshCheckArgv(['~/.local/share/elanous/bin/elanous', 'res', 'mesh-check', '--actor', 'GUARDIAN'])).toBe(true);
  expect(isSharedMeshCheckArgv(['mesh-check', '--mode', 'mesh-check'])).toBe(false);
  expect(isSharedMeshCheckArgv(['~/.local/share/elanous/bin/elanous', 'policy', 'drift'])).toBe(false);
  expect(isSharedMeshCheckArgv(undefined)).toBe(false);
});

test('sanitizes YAML args: filled known flags once, no dry-run, no unfilled placeholder', () => {
  expect(sanitizeMeshCheckArgs(['--actor', 'GUARDIAN', '--host', 'worker-a', '--peer', 'hq'])).toEqual({ actor: 'GUARDIAN', host: 'worker-a', peer: 'hq' });
  expect(sanitizeMeshCheckArgs(['--state-dir', '/s', '--actor', 'G', '--host', 'a', '--peer', 'b']).stateRoot).toBe('/s');
  for (const bad of [
    ['--actor', 'GUARDIAN', '--host', '{target}', '--peer', 'hq'],
    ['--state-dir', '{stateRoot}', '--actor', 'G', '--host', 'a', '--peer', 'b'],
    ['--actor', 'G', '--host', 'a', '--peer', 'b', '--dry-run'],
    ['--actor', 'G', '--host', 'a', '--peer', 'b', '--mode', 'drain'],
    ['--actor', 'G', '--host', 'a', '--host', 'c', '--peer', 'b'],
    ['--actor', 'G', '--host', '--peer', '--peer', 'b'],
    ['--actor', 'G', '--host', 'a'],
  ]) expect(() => sanitizeMeshCheckArgs(bad)).toThrow();
});

test('runSharedMeshCheck runs the res-ops host-maint mesh-check with the YAML actor and records its receipt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-ssh-mesh-door-'));
  dirs.push(dir);
  const facts = resourceFacts(seedMeshLedger(dir));
  const hosts = ['worker-a', 'worker-b'].map(host => ({ host, hq: false, health: 'healthy' as const, roles: ['gate' as const], paid: false, paidApproved: true, priority: 0, ncpu: null, note: null, source: 'ledger' as const }));
  const commands: string[] = [];
  const deps = {
    facts: { ...facts, hosts },
    now: () => Date.UTC(2026, 11, 13),
    transport: (request: { host: string; command: string }) => { commands.push(`${request.host}: ${request.command}`); return { exitCode: 0, signal: null, stdout: '', stderr: '' }; },
  };
  const result = runSharedMeshCheck(['--actor', 'GUARDIAN', '--host', 'worker-a', '--peer', 'worker-b'], { stateRoot: join(dir, 'ops'), deps });
  expect(result.ok).toBe(true);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toEndWith(' -- worker-b true');
  const row = readResOpsLedger(join(dir, 'ops')).entries.at(-1)!;
  expect([row.action, row.actor, row.target, row.status, row.detail?.peer]).toEqual(['host-maint.mesh-check', 'GUARDIAN', 'worker-a', 'ok', 'worker-b']);
  expect(() => runSharedMeshCheck(['--actor', 'GUARDIAN', '--host', '{target}', '--peer', 'worker-b'], { stateRoot: join(dir, 'ops'), deps })).toThrow();
  expect(commands).toHaveLength(1);
  expect(readResOpsLedger(join(dir, 'ops')).entries).toHaveLength(1);
});

test('runSharedMeshCheck probes the peer directly only on the named source worker; a third machine keeps the probe on --host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-ssh-mesh-source-'));
  dirs.push(dir);
  const facts = resourceFacts(seedMeshLedger(dir));
  const hosts = ['worker-a', 'worker-b'].map(host => ({ host, hq: false, health: 'healthy' as const, roles: ['gate' as const], paid: false, paidApproved: true, priority: 0, ncpu: null, note: null, source: 'ledger' as const }));
  const calls: Array<readonly string[]> = [];
  const deps = {
    facts: { ...facts, hosts },
    now: () => Date.UTC(2026, 11, 13),
    transport: (request: { sshArgs: readonly string[] }) => { calls.push(request.sshArgs); return { exitCode: 0, signal: null, stdout: '', stderr: '' }; },
  };
  const args = ['--actor', 'GUARDIAN', '--host', 'worker-a', '--peer', 'worker-b'];
  runSharedMeshCheck(args, { stateRoot: join(dir, 'ops'), deps, localHost: 'third-machine' });
  runSharedMeshCheck(args, { stateRoot: join(dir, 'ops'), deps, localHost: 'worker-a' });
  runSharedMeshCheck(args, { stateRoot: join(dir, 'ops'), deps, localHost: 'worker-a.lan' });
  // third machine: ssh worker-a '<ssh … -- worker-b true>' · source worker: ssh … -- worker-b true
  expect(calls[0]!.at(-2)).toBe('worker-a');
  expect(calls[0]!.at(-1)).toEndWith(' -- worker-b true');
  expect(calls[1]!.slice(-3)).toEqual(['--', 'worker-b', 'true']);
  expect(calls[1]).not.toContain('worker-a');
  // same short name, another domain = another machine: the probe stays on worker-a
  expect(calls[2]!.at(-2)).toBe('worker-a');
});
