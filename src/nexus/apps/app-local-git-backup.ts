// ── app-local-git-backup — 로컬 앱 Git 저장소 → 앱 오브젝트 스토리지 번들 백업·복구 ──
//
// 로컬 앱 Git 저장소를 `git bundle create --all` 로 자족적 번들로 묶어
// `ObjectStore` 의 비공개 앱 네임스페이스(`apps/<slug>/git-backups/...`)에 저장하고,
// 복구 시 SHA-256 무결성을 fail-closed 검증한 뒤 `git clone` 으로 정확히 동일 HEAD 를 복원한다.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appObjectKey, type ObjectStore } from '../../storage/object-store.js';

export interface AppGitBackupManifest {
  readonly schema: 1;
  readonly appSlug: string;
  readonly headSha: string;
  readonly branch: string;
  readonly bundleKey: string;
  readonly manifestKey: string;
  readonly bundleSha256: string;
  readonly bytes: number;
  readonly createdAt: string;
}

export interface BackupLocalAppGitOptions {
  readonly appSlug: string;
  readonly repoDir: string;
  readonly store: ObjectStore;
  readonly now?: () => Date;
}

export interface RestoreLocalAppGitOptions {
  readonly appSlug: string;
  readonly store: ObjectStore;
  readonly targetDir: string;
  readonly bundleKey?: string;
}

export interface RestoreLocalAppGitResult {
  readonly appSlug: string;
  readonly headSha: string;
  readonly bundleKey: string;
  readonly targetDir: string;
}

function runGit(repoDir: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd: repoDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** 로컬 앱 Git 저장소의 전체 이력을 번들로 묶어 앱 오브젝트 스토리지에 비공개 백업한다. */
export function backupLocalAppGitRepo(options: BackupLocalAppGitOptions): AppGitBackupManifest {
  const { appSlug, repoDir, store } = options;
  if (!existsSync(repoDir)) {
    throw new Error(`app git backup source directory does not exist: ${repoDir}`);
  }

  const headSha = runGit(repoDir, ['rev-parse', '--verify', 'HEAD']);
  if (!/^[0-9a-f]{40}$/i.test(headSha)) {
    throw new Error(`app git backup requires a valid commit HEAD in ${repoDir}`);
  }
  const branch = runGit(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'HEAD';

  const bundleKey = appObjectKey(appSlug, `git-backups/${headSha}.bundle`);
  const manifestKey = appObjectKey(appSlug, 'git-backups/latest.json');

  const scratchDir = mkdtempSync(join(tmpdir(), 'app-git-backup-'));
  try {
    const bundlePath = join(scratchDir, `${headSha}.bundle`);
    runGit(repoDir, ['bundle', 'create', bundlePath, '--all']);
    const bytes = new Uint8Array(readFileSync(bundlePath));
    const bundleSha256 = sha256Hex(bytes);

    store.put(bundleKey, bytes, { contentType: 'application/octet-stream' });

    const manifest: AppGitBackupManifest = {
      schema: 1,
      appSlug,
      headSha,
      branch,
      bundleKey,
      manifestKey,
      bundleSha256,
      bytes: bytes.byteLength,
      createdAt: (options.now ?? (() => new Date()))().toISOString(),
    };
    store.put(manifestKey, `${JSON.stringify(manifest, null, 2)}\n`, {
      contentType: 'application/json',
    });
    return manifest;
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

/** 앱 오브젝트 스토리지의 최신 백업 매니페스트를 읽는다. 없으면 null. */
export function readLatestAppGitBackupManifest(
  appSlug: string,
  store: ObjectStore,
): AppGitBackupManifest | null {
  const manifestKey = appObjectKey(appSlug, 'git-backups/latest.json');
  if (!store.head(manifestKey).exists) return null;

  const scratchDir = mkdtempSync(join(tmpdir(), 'app-git-manifest-'));
  try {
    const outPath = join(scratchDir, 'latest.json');
    store.get(manifestKey, outPath);
    const parsed = JSON.parse(readFileSync(outPath, 'utf8')) as Partial<AppGitBackupManifest>;
    if (
      parsed.schema !== 1 ||
      parsed.appSlug !== appSlug ||
      typeof parsed.headSha !== 'string' ||
      typeof parsed.bundleKey !== 'string' ||
      typeof parsed.bundleSha256 !== 'string'
    ) {
      throw new Error(`corrupt app git backup manifest for ${appSlug}`);
    }
    return parsed as AppGitBackupManifest;
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

/** 앱 오브젝트 스토리지에 저장된 모든 백업 번들 키를 반환한다. */
export function listLocalAppGitBackups(appSlug: string, store: ObjectStore): readonly string[] {
  const prefix = appObjectKey(appSlug, 'git-backups');
  return store.list(prefix).filter((key) => key.endsWith('.bundle')).sort();
}

/**
 * 오브젝트 스토리지 백업에서 앱 Git 저장소를 복구한다.
 * 번들 SHA-256 해시가 매니페스트와 일치하지 않으면 fail-closed 거부한다.
 */
export function restoreLocalAppGitRepo(options: RestoreLocalAppGitOptions): RestoreLocalAppGitResult {
  const { appSlug, store, targetDir } = options;
  const manifest = readLatestAppGitBackupManifest(appSlug, store);
  if (!manifest) {
    throw new Error(`no git backup manifest found for app ${appSlug}`);
  }

  const bundleKey = options.bundleKey ?? manifest.bundleKey;
  if (!store.head(bundleKey).exists) {
    throw new Error(`git backup bundle missing in object store: ${bundleKey}`);
  }

  const scratchDir = mkdtempSync(join(tmpdir(), 'app-git-restore-'));
  try {
    const bundlePath = join(scratchDir, 'restore.bundle');
    store.get(bundleKey, bundlePath);
    const bytes = new Uint8Array(readFileSync(bundlePath));
    const actualSha = sha256Hex(bytes);
    if (bundleKey === manifest.bundleKey && actualSha !== manifest.bundleSha256) {
      throw new Error(
        `git backup bundle integrity mismatch for ${appSlug}: expected ${manifest.bundleSha256}, got ${actualSha}`,
      );
    }

    execFileSync('git', ['clone', bundlePath, targetDir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const restoredHead = runGit(targetDir, ['rev-parse', '--verify', 'HEAD']);
    if (bundleKey === manifest.bundleKey && restoredHead !== manifest.headSha) {
      throw new Error(
        `restored git HEAD mismatch for ${appSlug}: expected ${manifest.headSha}, got ${restoredHead}`,
      );
    }
    return {
      appSlug,
      headSha: restoredHead,
      bundleKey,
      targetDir,
    };
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}
