import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveGitExecutable } from './git-executable.js';
import {
  diffShadow,
  listShadow,
  resolveShadowGit,
  restoreShadow,
  shadowPaths,
  snapshotShadow,
  targetIsGitRepo,
  type GitResult,
  type ShadowGit,
} from './shadow-repo.js';

function realGit(): ShadowGit {
  return (args, opts) => {
    const result = spawnSync('git', args, {
      cwd: opts?.cwd,
      env: opts?.env ?? process.env,
      encoding: 'utf8',
    });
    return {
      status: result.status ?? 1,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  };
}

const missingGit: ShadowGit = (): GitResult => ({ status: 127, stdout: '', stderr: 'git: command not found' });

describe('shadow repo', () => {
  test('스냅숏 → 수정 → 스냅숏 → 첫 커밋 복원: 원래 내용, b.txt 없음, 이력 4, .env 미추적, .git 없음', () => {
    const root = mkdtempSync(join(tmpdir(), 'shadow-repo-'));
    const target = join(root, 'folder');
    const instanceRoot = join(root, 'instance');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'a.txt'), 'original\n');
    writeFileSync(join(target, '.env'), 'SECRET=1\n');

    const git = realGit();
    const first = snapshotShadow({ target, instanceRoot, git, message: 'base' });
    expect(first.mode).toBe('git');

    writeFileSync(join(target, 'a.txt'), 'edited\n');
    writeFileSync(join(target, 'b.txt'), 'new\n');
    const second = snapshotShadow({ target, instanceRoot, git, message: 'edit' });
    expect(second.commit).not.toBe(first.commit);

    const restored = restoreShadow({ target, instanceRoot, git, commit: first.commit });
    expect(restored.mode).toBe('git');

    const names = readdirSync(target).sort();
    expect(names).toEqual(['.env', 'a.txt']);
    expect(readFileSync(join(target, 'a.txt'), 'utf8')).toBe('original\n');
    expect(existsSync(join(target, 'b.txt'))).toBe(false);
    expect(existsSync(join(target, '.git'))).toBe(false);

    const history = listShadow({ target, instanceRoot, git });
    expect(history).toHaveLength(4);
    expect(history.map((row) => row.message)).toEqual([
      `restore 후 ${first.commit}`,
      `restore 전 ${first.commit}`,
      'edit',
      'base',
    ]);

    const paths = shadowPaths(target, instanceRoot);
    const tree = spawnSync('git', ['--git-dir', paths.gitDir, 'ls-tree', '-r', '--name-only', first.commit], { encoding: 'utf8' });
    expect(tree.stdout.split('\n').filter((line) => line.length > 0)).toEqual(['a.txt']);
    expect(tree.stdout).not.toContain('.env');

    const marker = readFileSync(join(paths.gitDir, 'elanous-target'), 'utf8');
    expect(marker.trim().length).toBeGreaterThan(0);
    const exclude = readFileSync(join(paths.gitDir, 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('node_modules/');
    expect(exclude).toContain('.env*');
    expect(exclude).toContain('.git/');

    const diff = diffShadow({ target, instanceRoot, git, from: first.commit, to: second.commit });
    expect(diff).toContain('b.txt');

    rmSync(root, { recursive: true, force: true });
  });

  test('git 이 없으면 mode=copy 이고 snapshotsDir 사본에 a.txt 가 있다', () => {
    const root = mkdtempSync(join(tmpdir(), 'shadow-copy-'));
    const target = join(root, 'folder');
    const instanceRoot = join(root, 'instance');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'a.txt'), 'original\n');
    writeFileSync(join(target, '.env'), 'SECRET=1\n');

    const at = new Date('2026-09-27T00:00:00.000Z');
    const snap = snapshotShadow({ target, instanceRoot, git: missingGit, now: () => at, message: 'copy me' });
    expect(snap.mode).toBe('copy');

    const paths = shadowPaths(target, instanceRoot);
    const copy = join(paths.snapshotsDir, snap.commit, 'a.txt');
    expect(existsSync(copy)).toBe(true);
    expect(readFileSync(copy, 'utf8')).toBe('original\n');
    expect(existsSync(join(paths.snapshotsDir, snap.commit, '.env'))).toBe(false);
    expect(existsSync(join(target, '.git'))).toBe(false);

    const listed = listShadow({ target, instanceRoot, git: missingGit });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.commit).toBe(snap.commit);
    expect(listed[0]?.message).toBe('copy me');

    rmSync(root, { recursive: true, force: true });
  });
});

function writeGitWrapper(wrapperPath: string, realGitBin: string, invocationLog: string): void {
  const script = `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(invocationLog)}\nexec ${JSON.stringify(realGitBin)} "$@"\n`;
  writeFileSync(wrapperPath, script, 'utf8');
  chmodSync(wrapperPath, 0o755);
}

function hostGitBinary(): string {
  const resolved = resolveGitExecutable();
  if (!resolved.available || !resolved.executable) {
    throw new Error('host git binary is required for live shadow-repo tests');
  }
  return resolved.executable;
}

describe('DESKTOP-BUNDLED-GIT-2: live shadow-repo Git selection', () => {
  test('prefers system Git on PATH, supports worktree/commit/diff/restore without mutating PATH', () => {
    const hostGit = hostGitBinary();
    const root = mkdtempSync(join(tmpdir(), 'shadow-git-sys-'));
    const sysDir = join(root, 'sys');
    const appRoot = join(root, 'app');
    const bundledDir = join(appRoot, 'resources', 'git', 'bin');
    const target = join(root, 'project');
    const instanceRoot = join(root, 'instance');
    mkdirSync(sysDir, { recursive: true });
    mkdirSync(bundledDir, { recursive: true });
    mkdirSync(target, { recursive: true });

    const sysExe = join(sysDir, 'git');
    const bundledExe = join(bundledDir, 'git');
    const sysLog = join(root, 'sys.log');
    const bundledLog = join(root, 'bundled.log');
    writeGitWrapper(sysExe, hostGit, sysLog);
    writeGitWrapper(bundledExe, hostGit, bundledLog);

    writeFileSync(join(target, 'app.ts'), 'export const v = 1;\n');
    writeFileSync(join(target, '.env'), 'KEEP=true\n');

    const beforeProcessPath = process.env.PATH;
    const env = Object.freeze({ PATH: sysDir });
    const gitSelection = { platform: 'linux' as const, env, appRoot };

    try {
      expect(targetIsGitRepo(target, { gitSelection })).toBe(false);

      const first = snapshotShadow({ target, instanceRoot, gitSelection, message: 'sys-base' });
      expect(first.mode).toBe('git');
      expect(first.gitSource).toBe('system');
      expect(first.executable).toBe(sysExe);

      writeFileSync(join(target, 'app.ts'), 'export const v = 2;\n');
      writeFileSync(join(target, 'extra.ts'), 'export const extra = true;\n');
      expect(diffShadow({ target, instanceRoot, gitSelection, from: first.commit })).toContain('export const v = 2;');

      const second = snapshotShadow({ target, instanceRoot, gitSelection, message: 'sys-edit' });
      expect(second.mode).toBe('git');
      expect(second.executable).toBe(sysExe);

      const restored = restoreShadow({ target, instanceRoot, gitSelection, commit: first.commit });
      expect(restored.mode).toBe('git');
      expect(restored.executable).toBe(sysExe);

      expect(readFileSync(join(target, 'app.ts'), 'utf8')).toBe('export const v = 1;\n');
      expect(existsSync(join(target, 'extra.ts'))).toBe(false);
      expect(readFileSync(join(target, '.env'), 'utf8')).toBe('KEEP=true\n');
      expect(existsSync(join(target, '.git'))).toBe(false);
      expect(listShadow({ target, instanceRoot, gitSelection }).length).toBe(4);
      expect(existsSync(sysLog)).toBe(true);
      expect(existsSync(bundledLog)).toBe(false);
      expect(env.PATH).toBe(sysDir);
      expect(process.env.PATH).toBe(beforeProcessPath);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('falls back to bundled Git when system Git is absent and skips unbacked macOS CLT shim', () => {
    const hostGit = hostGitBinary();
    const root = mkdtempSync(join(tmpdir(), 'shadow-git-bundled-'));
    const emptyPathDir = join(root, 'empty-bin');
    const appRoot = join(root, 'app');
    const bundledDir = join(appRoot, 'resources', 'git', 'bin');
    const target = join(root, 'project');
    const instanceRoot = join(root, 'instance');
    mkdirSync(emptyPathDir, { recursive: true });
    mkdirSync(bundledDir, { recursive: true });
    mkdirSync(target, { recursive: true });

    const bundledExe = join(bundledDir, 'git');
    const bundledLog = join(root, 'bundled.log');
    writeGitWrapper(bundledExe, hostGit, bundledLog);

    writeFileSync(join(target, 'notes.md'), 'initial\n');

    const beforeProcessPath = process.env.PATH;
    const env = Object.freeze({ PATH: `/usr/bin:${emptyPathDir}` });
    const gitSelection = {
      platform: 'darwin' as const,
      env,
      appRoot,
      resourcesPath: join(appRoot, 'resources'),
      appleCltReady: false,
      pathExists: (p: string) => p === bundledExe || p === '/usr/bin/git',
      isExecutable: (p: string) => p === bundledExe || p === '/usr/bin/git',
    };

    try {
      const resolved = resolveShadowGit({ gitSelection });
      expect(resolved.source).toBe('bundled');
      expect(resolved.executable).toBe(bundledExe);
      expect(resolved.selection?.skipped).toEqual([{ path: '/usr/bin/git', reason: 'apple-clt-shim' }]);

      const first = snapshotShadow({ target, instanceRoot, gitSelection, message: 'bundled-base' });
      expect(first.mode).toBe('git');
      expect(first.gitSource).toBe('bundled');
      expect(first.executable).toBe(bundledExe);

      writeFileSync(join(target, 'notes.md'), 'changed\n');
      writeFileSync(join(target, 'added.txt'), 'temp\n');
      const restored = restoreShadow({ target, instanceRoot, gitSelection, commit: first.commit });
      expect(restored.mode).toBe('git');
      expect(restored.executable).toBe(bundledExe);
      expect(readFileSync(join(target, 'notes.md'), 'utf8')).toBe('initial\n');
      expect(existsSync(join(target, 'added.txt'))).toBe(false);
      expect(existsSync(join(target, '.git'))).toBe(false);
      expect(readFileSync(bundledLog, 'utf8')).toContain('init --bare');
      expect(process.env.PATH).toBe(beforeProcessPath);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('preserves original project files when selected executable fails on probe or mid-restore', () => {
    const hostGit = hostGitBinary();
    const root = mkdtempSync(join(tmpdir(), 'shadow-git-fail-'));
    const sysDir = join(root, 'sys');
    const target = join(root, 'project');
    const instanceRoot = join(root, 'instance');
    mkdirSync(sysDir, { recursive: true });
    mkdirSync(target, { recursive: true });

    const brokenExe = join(sysDir, 'git');
    writeFileSync(brokenExe, '#!/bin/sh\necho "broken git" >&2\nexit 2\n', 'utf8');
    chmodSync(brokenExe, 0o755);

    writeFileSync(join(target, 'main.txt'), 'original content\n');
    writeFileSync(join(target, '.env'), 'TOKEN=safe\n');

    const env = Object.freeze({ PATH: sysDir });
    const gitSelection = { platform: 'linux' as const, env };

    try {
      const snap = snapshotShadow({ target, instanceRoot, gitSelection, message: 'fallback-copy' });
      expect(snap.mode).toBe('copy');
      expect(snap.executable).toBe(brokenExe);
      expect(readFileSync(join(target, 'main.txt'), 'utf8')).toBe('original content\n');
      expect(readFileSync(join(target, '.env'), 'utf8')).toBe('TOKEN=safe\n');

      expect(() => restoreShadow({ target, instanceRoot, gitSelection, commit: snap.commit })).toThrow(
        'shadow restore requires git',
      );
      expect(readFileSync(join(target, 'main.txt'), 'utf8')).toBe('original content\n');

      // Now install a wrapper that succeeds for snapshots, then fails on ls-tree/checkout during restore.
      const partialLog = join(root, 'partial.log');
      const partialScript = [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> ${JSON.stringify(partialLog)}`,
        'case "$*" in',
        '  *ls-tree* ) echo "simulated ls-tree failure" >&2; exit 2 ;;',
        '  * ) exec ' + JSON.stringify(hostGit) + ' "$@" ;;',
        'esac',
      ].join('\n') + '\n';
      writeFileSync(brokenExe, partialScript, 'utf8');
      chmodSync(brokenExe, 0o755);

      const first = snapshotShadow({ target, instanceRoot, gitSelection, message: 'good-base' });
      expect(first.mode).toBe('git');
      writeFileSync(join(target, 'main.txt'), 'user dirty edit\n');
      writeFileSync(join(target, 'untracked-user.txt'), 'must not be deleted\n');

      expect(() => restoreShadow({ target, instanceRoot, gitSelection, commit: first.commit })).toThrow(
        'shadow git ls-tree failed',
      );
      expect(readFileSync(join(target, 'main.txt'), 'utf8')).toBe('user dirty edit\n');
      expect(readFileSync(join(target, 'untracked-user.txt'), 'utf8')).toBe('must not be deleted\n');
      expect(readFileSync(join(target, '.env'), 'utf8')).toBe('TOKEN=safe\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
