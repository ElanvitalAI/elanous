/**
 * RAIL-ISOLATED-ARTIFACT — isolated build → SHA-256 digest verification → atomic staging/rollback adapter
 * wired into the canonical updater path (`runUpdateThroughRailLedger → runUpdateForInstallation → runSelfUpdate → installDevBuild`).
 *
 * Non-blocking invariant:
 * - Absent adapter = existing operating updater path runs unchanged (zero blocking, zero unconditional exit 78).
 * - Present adapter = verifies allowed build host, fixed 40-char target SHA, exclusive staging lock, regular-file boundary,
 *   and SHA-256 digest before invoking the updater; any build/digest/host/lock/install failure rolls back staged state cleanly
 *   without touching prior active artifacts or operating rail files.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const FULL_SHA = /^[0-9a-f]{40}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const HOST_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;

export type IsolatedArtifactErrorCode =
  | 'invalid-target-sha'
  | 'host-disallowed'
  | 'lock-contention'
  | 'build-failed'
  | 'sha-mismatch'
  | 'unsafe-artifact-path'
  | 'digest-mismatch'
  | 'staging-failed';

export interface IsolatedArtifactBuildResult {
  readonly exitCode: number;
  readonly commit: string;
  readonly archivePath: string;
  readonly sha256: string;
  readonly detail?: string;
}

export interface IsolatedArtifactPort {
  /** Allowed remote/isolated build host names (non-empty allowlist; never hardcoded in code). */
  readonly allowedBuildHosts: readonly string[];
  /** Selected build host for this run — must belong to `allowedBuildHosts`. */
  readonly buildHost: string;
  /** Isolated staging root (locks, candidates, active manifest). Never points to live rail templates. */
  readonly stagingRoot: string;
  /** Isolated builder invoked on the allowed build host for a fixed 40-char commit SHA. */
  readonly build: (input: {
    readonly targetSha: string;
    readonly buildHost: string;
    readonly workDir: string;
  }) => Promise<IsolatedArtifactBuildResult> | IsolatedArtifactBuildResult;
  /** Optional liveness predicate for dead-PID lock recovery (default: `process.kill(pid, 0)`). */
  readonly pidAlive?: (pid: number) => boolean;
}

export interface StagedArtifactReceipt {
  readonly targetSha: string;
  readonly buildHost: string;
  readonly sha256: string;
  readonly stagedArchivePath: string;
  readonly manifestPath: string;
  readonly activeManifestPath: string;
  readonly env: Readonly<Record<string, string>>;
  /** Promote staged candidate to active manifest and release staging lock. */
  readonly commit: () => void;
  /** Remove staged candidate, restore prior active manifest if changed, and release staging lock. */
  readonly rollback: (reason: string) => void;
}

export type StageIsolatedArtifactOutcome =
  | { readonly ok: true; readonly receipt: StagedArtifactReceipt }
  | { readonly ok: false; readonly code: IsolatedArtifactErrorCode; readonly exitCode: 1; readonly reason: string };

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function defaultPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(realpathSync(root), realpathSync(candidate));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function acquireStagingLock(
  lockPath: string,
  pidAlive: (pid: number) => boolean,
): { ok: true; release: () => void } | { ok: false; holder: string } {
  mkdirSync(resolve(lockPath, '..'), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
      let released = false;
      return {
        ok: true,
        release: () => {
          if (released) return;
          released = true;
          try { unlinkSync(lockPath); } catch { /* already gone */ }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        return { ok: false, holder: String(error) };
      }
      let raw = '';
      try { raw = readFileSync(lockPath, 'utf8').trim(); } catch { continue; }
      const holderPid = Number(raw.split(/\s+/u)[0]);
      if (Number.isInteger(holderPid) && holderPid > 0 && pidAlive(holderPid)) {
        return { ok: false, holder: `pid=${holderPid}` };
      }
      // Dead PID lock recovery: remove stale lock only when still carrying the same stale content.
      try {
        if (readFileSync(lockPath, 'utf8').trim() === raw) unlinkSync(lockPath);
      } catch { /* another writer raced */ }
    }
  }
  return { ok: false, holder: 'contended' };
}

/**
 * Stage and verify an isolated build artifact for a fixed target SHA without touching live operating rail paths.
 * Caller MUST call either `receipt.commit()` (after install succeeds) or `receipt.rollback(why)` (on install failure).
 */
export async function stageIsolatedArtifact(
  targetShaRaw: string,
  port: IsolatedArtifactPort,
): Promise<StageIsolatedArtifactOutcome> {
  const targetSha = targetShaRaw.trim().toLowerCase();
  if (!FULL_SHA.test(targetSha)) {
    return { ok: false, code: 'invalid-target-sha', exitCode: 1, reason: `target SHA must be 40-hex: ${targetShaRaw}` };
  }
  const buildHost = port.buildHost.trim();
  const allowed = new Set(port.allowedBuildHosts.map((h) => h.trim().toLowerCase()).filter((h) => HOST_NAME.test(h)));
  if (!HOST_NAME.test(buildHost) || !allowed.has(buildHost.toLowerCase())) {
    return {
      ok: false,
      code: 'host-disallowed',
      exitCode: 1,
      reason: `build host ${buildHost || '(empty)'} is not in allowedBuildHosts [${[...allowed].join(', ')}]`,
    };
  }

  const stagingRoot = resolve(port.stagingRoot);
  mkdirSync(stagingRoot, { recursive: true });
  const lockPath = join(stagingRoot, '.artifact-stage.lock');
  const lock = acquireStagingLock(lockPath, port.pidAlive ?? defaultPidAlive);
  if (!lock.ok) {
    return { ok: false, code: 'lock-contention', exitCode: 1, reason: `staging lock held (${lock.holder})` };
  }

  const sha12 = targetSha.slice(0, 12);
  const workDir = join(stagingRoot, 'work', `${sha12}-${process.pid}-${Date.now()}`);
  const candidateDir = join(stagingRoot, 'candidates', `${sha12}-${process.pid}-${Date.now()}`);
  const activeManifestPath = join(stagingRoot, 'active.json');
  const priorActiveBytes = existsSync(activeManifestPath) ? readFileSync(activeManifestPath) : null;

  const cleanupWork = () => {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  const abort = (code: IsolatedArtifactErrorCode, reason: string): StageIsolatedArtifactOutcome => {
    cleanupWork();
    try { rmSync(candidateDir, { recursive: true, force: true }); } catch { /* best effort */ }
    lock.release();
    return { ok: false, code, exitCode: 1, reason };
  };

  try {
    mkdirSync(workDir, { recursive: true });
    let built: IsolatedArtifactBuildResult;
    try {
      built = await port.build({ targetSha, buildHost, workDir });
    } catch (error) {
      return abort('build-failed', `isolated build threw on ${buildHost}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (built.exitCode !== 0) {
      return abort('build-failed', `isolated build exited ${built.exitCode} on ${buildHost}${built.detail ? `: ${built.detail}` : ''}`);
    }
    if (built.commit.trim().toLowerCase() !== targetSha) {
      return abort('sha-mismatch', `artifact commit ${built.commit.slice(0, 12)} ≠ target ${sha12}`);
    }
    const expectedDigest = built.sha256.trim().toLowerCase();
    if (!SHA256_HEX.test(expectedDigest)) {
      return abort('digest-mismatch', `declared sha256 is not 64-hex: ${built.sha256}`);
    }
    const rawArchivePath = resolve(built.archivePath);
    if (!existsSync(rawArchivePath)) {
      return abort('unsafe-artifact-path', `artifact archive missing: ${rawArchivePath}`);
    }
    const stat = lstatSync(rawArchivePath);
    if (!stat.isFile() || stat.isSymbolicLink() || !isInsideRoot(stagingRoot, rawArchivePath)) {
      return abort('unsafe-artifact-path', `artifact archive must be a regular file inside stagingRoot: ${rawArchivePath}`);
    }
    const actualDigest = sha256File(rawArchivePath);
    if (actualDigest !== expectedDigest) {
      return abort('digest-mismatch', `artifact sha256 mismatch: actual ${actualDigest.slice(0, 12)} ≠ expected ${expectedDigest.slice(0, 12)}`);
    }

    mkdirSync(candidateDir, { recursive: true });
    const stagedArchivePath = join(candidateDir, 'artifact.tar');
    copyFileSync(rawArchivePath, stagedArchivePath);
    // Re-verify staged copy bytes before exposing to the updater.
    if (sha256File(stagedArchivePath) !== expectedDigest) {
      return abort('digest-mismatch', 'staged artifact copy sha256 mismatch');
    }
    const manifestPath = join(candidateDir, 'manifest.json');
    const manifest = {
      schema: 'rail-isolated-artifact/1',
      targetSha,
      buildHost,
      sha256: actualDigest,
      archive: stagedArchivePath,
      stagedAt: new Date().toISOString(),
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    cleanupWork();

    let finalized = false;
    const commit = (): void => {
      if (finalized) return;
      finalized = true;
      try {
        const tmp = `${activeManifestPath}.${process.pid}.tmp`;
        writeFileSync(tmp, `${JSON.stringify({ ...manifest, committedAt: new Date().toISOString() }, null, 2)}\n`);
        renameSync(tmp, activeManifestPath);
      } finally {
        lock.release();
      }
    };
    const rollback = (_reason: string): void => {
      if (finalized) return;
      finalized = true;
      try {
        try { rmSync(candidateDir, { recursive: true, force: true }); } catch { /* best effort */ }
        if (priorActiveBytes !== null) {
          const tmp = `${activeManifestPath}.${process.pid}.rb`;
          writeFileSync(tmp, priorActiveBytes);
          renameSync(tmp, activeManifestPath);
        } else if (existsSync(activeManifestPath)) {
          try { unlinkSync(activeManifestPath); } catch { /* best effort */ }
        }
      } finally {
        lock.release();
      }
    };

    return {
      ok: true,
      receipt: {
        targetSha,
        buildHost,
        sha256: actualDigest,
        stagedArchivePath,
        manifestPath,
        activeManifestPath,
        env: {
          ELANOUS_ISOLATED_ARTIFACT_PATH: stagedArchivePath,
          ELANOUS_ISOLATED_ARTIFACT_SHA256: actualDigest,
          ELANOUS_ISOLATED_ARTIFACT_COMMIT: targetSha,
          ELANOUS_ISOLATED_ARTIFACT_HOST: buildHost,
        },
        commit,
        rollback,
      },
    };
  } catch (error) {
    return abort('staging-failed', error instanceof Error ? error.message : String(error));
  }
}
