import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createObjectStore } from '../../storage/object-store.js';
import {
  backupLocalAppGitRepo,
  listLocalAppGitBackups,
  readLatestAppGitBackupManifest,
  restoreLocalAppGitRepo,
} from './app-local-git-backup.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initSampleGitRepo(dir: string): string {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test Author');
  writeFileSync(join(dir, 'index.ts'), 'export const hello = "app-v1";\n', 'utf8');
  git('add', 'index.ts');
  git('commit', '-m', 'initial app commit');
  return git('rev-parse', 'HEAD');
}

function makeLocalStore(localDir: string) {
  return createObjectStore({
    provider: 'local',
    localDir,
    bucket: 'app-backups',
    publicBucket: 'app-public',
    prefix: 'test',
  });
}

describe('APP-LOCAL-GIT-BACKUP', () => {
  test('backs up local git repo bundle into app object store and restores exact HEAD + files', () => {
    const repoDir = makeTempDir('app-git-src-');
    const storeDir = makeTempDir('app-git-store-');
    const restoreDir = join(makeTempDir('app-git-restore-parent-'), 'restored');

    const headSha = initSampleGitRepo(repoDir);
    const store = makeLocalStore(storeDir);

    const manifest = backupLocalAppGitRepo({
      appSlug: 'my-demo-app',
      repoDir,
      store,
    });

    expect(manifest.appSlug).toBe('my-demo-app');
    expect(manifest.headSha).toBe(headSha);
    expect(manifest.bundleKey).toBe(`apps/my-demo-app/git-backups/${headSha}.bundle`);
    expect(store.head(manifest.bundleKey).exists).toBe(true);
    expect(listLocalAppGitBackups('my-demo-app', store)).toEqual([manifest.bundleKey]);
    expect(readLatestAppGitBackupManifest('my-demo-app', store)).toEqual(manifest);

    const restored = restoreLocalAppGitRepo({
      appSlug: 'my-demo-app',
      store,
      targetDir: restoreDir,
    });
    expect(restored.headSha).toBe(headSha);
    expect(readFileSync(join(restoreDir, 'index.ts'), 'utf8')).toBe('export const hello = "app-v1";\n');
  });

  test('fails closed when stored bundle bytes are tampered with after backup', () => {
    const repoDir = makeTempDir('app-git-tamper-src-');
    const storeDir = makeTempDir('app-git-tamper-store-');
    const restoreDir = join(makeTempDir('app-git-tamper-out-'), 'restored');

    initSampleGitRepo(repoDir);
    const store = makeLocalStore(storeDir);

    const manifest = backupLocalAppGitRepo({
      appSlug: 'tamper-app',
      repoDir,
      store,
    });

    // Overwrite bundle in store with corrupted bytes
    store.put(manifest.bundleKey, new Uint8Array([0x00, 0x01, 0x02, 0x03]));

    expect(() =>
      restoreLocalAppGitRepo({
        appSlug: 'tamper-app',
        store,
        targetDir: restoreDir,
      }),
    ).toThrow('integrity mismatch');
  });
});
