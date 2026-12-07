import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedMeshLedger } from '../../ux-sim/sim-world/fleet/worker-ssh-mesh.js';
import { reconcileWorkerSshMesh, type WorkerMeshExecutor } from './worker-ssh-mesh.js';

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
