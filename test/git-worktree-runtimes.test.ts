// ── EnterWorktree / ExitWorktree runtime tests (GT4) ──

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  enterWorktreeRuntime,
  exitWorktreeRuntime,
  setWorktreeRuntimeDeps,
} from '../src/tool-runtime/git-worktree-runtimes';
import {
  __resetSessionWorkingDir,
  getSessionCwd,
  initSessionWorkingDir,
  setSessionCwd,
} from '../src/session/working-dir';
import {
  worktreeParentDir,
  clearWorktreeSession,
  loadWorktreeSession,
} from '../src/git-fs/worktree';
import { __resetGitFsCache } from '../src/git-fs';
import { configuredWorktreeRoot, setUserConfigOverlay } from '../src/user-config';
import { effectiveStateRoot } from '../src/instance/resolve';

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd, stdio: 'pipe',
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
    },
  });
}

const SID = 'test-' + String(process.pid);

describe('EnterWorktree / ExitWorktree runtimes', () => {
  let repo: string;
  let worktreeRootDir: string;
  let parentCleanupPath: string | null = null;

  beforeEach(() => {
    __resetSessionWorkingDir();
    __resetGitFsCache();
    setWorktreeRuntimeDeps({ sessionId: () => SID });
    clearWorktreeSession(SID);
    repo = mkdtempSync(join(tmpdir(), 'gt4-repo-'));
    // A configured pool must not override the isolated test state pool.
    worktreeRootDir = mkdtempSync(join(tmpdir(), 'gt4-wtroot-'));
    setUserConfigOverlay((c) => ({
      ...c,
      tools: { ...c.tools, selfImplement: { ...c.tools.selfImplement, worktreeRoot: worktreeRootDir } },
    }));
    runGit(repo, ['init', '-q', '-b', 'main']);
    writeFileSync(join(repo, 'a.txt'), 'hi');
    runGit(repo, ['add', '.']);
    runGit(repo, ['commit', '-q', '-m', 'init']);
    initSessionWorkingDir(repo);
    // Cleanup must follow the runtime's isolated pool, not the ignored config overlay.
    parentCleanupPath = worktreeParentDir(repo, configuredWorktreeRoot());
  });

  afterEach(() => {
    __resetSessionWorkingDir();
    __resetGitFsCache();
    setWorktreeRuntimeDeps(null);
    clearWorktreeSession(SID);
    try { rmSync(repo, { recursive: true, force: true }); } catch {}
    if (parentCleanupPath && existsSync(parentCleanupPath)) {
      try { rmSync(parentCleanupPath, { recursive: true, force: true }); } catch {}
    }
    try { rmSync(worktreeRootDir, { recursive: true, force: true }); } catch {}
    setUserConfigOverlay(null);
  });

  test('EnterWorktree creates worktree + branch + flips SWD', async () => {
    const r = await enterWorktreeRuntime.run({ name: 'feat-x' }, { surface: 'dashboard' });
    expect(r.branch).toBe('feat-x');
    expect(r.path).toContain('.worktrees');
    expect(existsSync(r.path)).toBe(true);
    expect(getSessionCwd()).toBe(resolve(r.path));
    // Persisted session state
    const s = loadWorktreeSession(SID);
    expect(s).not.toBeNull();
    expect(s!.branch).toBe('feat-x');
    expect(s!.previousCwd).toBe(resolve(repo));
  });

  test('EnterWorktree records agent ownership provenance in the created worktree', async () => {
    const r = await enterWorktreeRuntime.run({ name: 'feat-provenance' }, { surface: 'dashboard' });

    expect(runGit(r.path, ['config', '--get', 'extensions.worktreeConfig']).trim()).toBe('true');
    expect(runGit(r.path, ['config', '--worktree', '--get', 'elanous.harness.owner']).trim()).toBe(`agent:${SID}`);
    expect(runGit(r.path, ['config', '--worktree', '--get', 'elanous.harness.command']).trim()).toBe('elanous enter_worktree');
    expect(runGit(r.path, ['config', '--worktree', '--get', 'elanous.harness.createdAt']).trim()).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(r.provenanceError).toBeUndefined();
  });

  test('EnterWorktree retains its workspace and reports a provenance failure', async () => {
    setWorktreeRuntimeDeps({
      sessionId: () => SID,
      recordWorktreeProvenance: () => { throw new Error('provenance unavailable'); },
    });

    const r = await enterWorktreeRuntime.run({ name: 'feat-provenance-failure' }, { surface: 'dashboard' });

    expect(existsSync(r.path)).toBe(true);
    expect(getSessionCwd()).toBe(resolve(r.path));
    expect(r.provenanceError).toBe('provenance unavailable');
    expect(r.output).toContain('ownership recording failed: provenance unavailable');
  });

  test('EnterWorktree rejects invalid branch names', async () => {
    await expect(
      enterWorktreeRuntime.run({ name: '-invalid' }, { surface: 'dashboard' }),
    ).rejects.toThrow();
    await expect(
      enterWorktreeRuntime.run({ name: 'has space' }, { surface: 'dashboard' }),
    ).rejects.toThrow();
    await expect(
      enterWorktreeRuntime.run({ name: '' }, { surface: 'dashboard' }),
    ).rejects.toThrow(/required/);
  });

  test('ExitWorktree restores SWD; keeps dir by default', async () => {
    const r = await enterWorktreeRuntime.run({ name: 'feat-y' }, { surface: 'dashboard' });
    const wtPath = r.path;
    const exitRes = await exitWorktreeRuntime.run({}, { surface: 'dashboard' });
    expect(exitRes.returnedTo).toBe(resolve(repo));
    expect(exitRes.pruned).toBe(false);
    expect(getSessionCwd()).toBe(resolve(repo));
    expect(existsSync(wtPath)).toBe(true);
    expect(loadWorktreeSession(SID)).toBeNull();
  });

  test('ExitWorktree with prune removes the worktree dir', async () => {
    const r = await enterWorktreeRuntime.run({ name: 'feat-p' }, { surface: 'dashboard' });
    const wtPath = r.path;
    const exitRes = await exitWorktreeRuntime.run({ prune: true }, { surface: 'dashboard' });
    expect(exitRes.pruned).toBe(true);
    expect(existsSync(wtPath)).toBe(false);
  });

  test('ExitWorktree errors when no session is active', async () => {
    await expect(
      exitWorktreeRuntime.run({}, { surface: 'dashboard' }),
    ).rejects.toThrow(/no active worktree session/);
  });

  test('EnterWorktree errors outside a git repo', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'gt4-outside-'));
    try {
      setSessionCwd(outside, 'user');
      await expect(
        enterWorktreeRuntime.run({ name: 'x' }, { surface: 'dashboard' }),
      ).rejects.toThrow(/not inside a git repo/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('EnterWorktree from inside an existing worktree creates siblings of MAIN repo', async () => {
    const r1 = await enterWorktreeRuntime.run({ name: 'feat-a' }, { surface: 'dashboard' });
    // SWD is now inside feat-a. Clear session so a second EnterWorktree is valid.
    clearWorktreeSession(SID);
    const r2 = await enterWorktreeRuntime.run({ name: 'feat-b' }, { surface: 'dashboard' });
    // Both are siblings under the main repository's isolated worktree pool.
    expect(dirname(r2.path)).toBe(dirname(r1.path));
    expect(basename(r2.path)).toBe('feat-b');
    expect(basename(dirname(r2.path))).toBe(`${basename(repo)}.worktrees`);
    expect(r2.path.startsWith(join(effectiveStateRoot(), 'worktrees') + sep)).toBe(true);
  });
});
