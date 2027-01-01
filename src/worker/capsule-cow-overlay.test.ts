import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitCowPlumbing, diffCowTree, materializeCowTree, type CowBackendKind } from './capsule-cow.js';
import { snapshotFs } from './capsule-snapshot-posix.js';

const isLinux = process.platform === 'linux';

// Run in a disposable user+mount namespace as an unprivileged host user. The writer
// drops all capabilities, so namespace root cannot bypass the sealed file's mode.
for (const backend of ['overlayfs', 'fuse-overlayfs'] as const satisfies readonly CowBackendKind[]) {
  test.if(isLinux)(`${backend} permits an unprivileged edit and commit over a sealed lower`, async () => {
    if (backend === 'overlayfs' && process.env.CAPSULE_OVERLAY_NAMESPACE !== '1') {
      // A mount in a child namespace must be exercised there, not in the host namespace.
      const output = execFileSync('unshare', ['--user', '--map-root-user', '--mount', process.execPath, 'test', import.meta.path, '-t', '^overlayfs permits an unprivileged edit and commit over a sealed lower$'], {
        env: { ...process.env, CAPSULE_OVERLAY_NAMESPACE: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (!output.includes('overlay namespace proof completed')) throw new Error('Overlay namespace proof did not run');
      return;
    }
    if (backend === 'fuse-overlayfs') {
      try {
        execFileSync('which', ['fuse-overlayfs'], { stdio: 'ignore' });
      } catch {
        // fuse-overlayfs is an optional Linux host package; skip when not installed.
        return;
      }
    }
    const root = mkdtempSync(join(tmpdir(), 'cow-overlay-test-'));
    const repo = join(root, 'repo');
    const lower = join(root, 'lower');
    mkdirSync(repo);
    mkdirSync(join(lower, 'nested'), { recursive: true });
    mkdirSync(join(repo, 'nested'));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    writeFileSync(join(repo, 'nested', 'file.txt'), 'before\n');
    writeFileSync(join(lower, 'nested', 'file.txt'), 'before\n');
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'base');
    const baseSha = git('rev-parse', 'HEAD').trim();
    snapshotFs.seal(lower);
    const cow = await materializeCowTree(lower, join(root, 'cow'), { backend });
    try {
      expect(cow.backend).toBe(backend);
      expect(cow.mounted).toBe(true);
      execFileSync('setpriv', ['--bounding-set=-all', '--inh-caps=-all', '--ambient-caps=-all', '--no-new-privs', 'sh', '-c', 'printf "after\\n" > "$1"', 'writer', join(cow.dir, 'nested', 'file.txt')]);
      const changes = diffCowTree(lower, cow.dir);
      expect(changes).toEqual({ added: [], modified: ['nested/file.txt'], deleted: [] });
      const commit = commitCowPlumbing({ repo, baseSha, branch: 'capsule/edit', cowDir: cow.dir, changes, message: 'edit' });
      expect(git('show', `${commit.commit}:nested/file.txt`)).toBe('after\n');
      expect(readFileSync(join(lower, 'nested', 'file.txt'), 'utf8')).toBe('before\n');
      if (backend === 'overlayfs') console.log('overlay namespace proof completed');
    } finally {
      await cow.cleanup();
      snapshotFs.remove(root);
    }
  });
}
