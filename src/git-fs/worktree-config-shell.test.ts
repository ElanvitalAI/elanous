import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enableWorktreeConfigShellLines } from './worktree-config-shell.js';
import { canonicalOutputPath } from '../agent-mission/mission-out.js';

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

describe('FLEET-SPOT-WORKTREE-BARE', () => {
  test('a shared core.bare=true moves to config.worktree before the extension turns on — linked trees stay work trees', () => {
    const root = mkdtempSync(join(tmpdir(), 'wtc-'));
    try {
      const seed = join(root, 'seed');
      mkdirSync(seed);
      git(seed, 'init', '-q', '-b', 'main');
      git(seed, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'seed');
      const bare = join(root, 'repo.git');
      git(root, 'clone', '-q', '--bare', seed, bare);
      const fleet = join(root, 'fleet-repo');
      git(bare, 'worktree', 'add', '-q', '--detach', fleet, 'main');
      const tree = join(root, 'tree');
      git(fleet, 'worktree', 'add', '-q', '--detach', tree, 'HEAD');
      execFileSync('sh', ['-c', enableWorktreeConfigShellLines(`-C "${tree}"`).join('\n')], { encoding: 'utf8' });
      expect(git(fleet, 'rev-parse', '--is-inside-work-tree')).toBe('true');
      expect(git(tree, 'rev-parse', '--is-inside-work-tree')).toBe('true');
      expect(git(bare, 'rev-parse', '--is-bare-repository')).toBe('true');
      expect(git(bare, 'config', '--file', join(bare, 'config'), '--get', 'extensions.worktreeConfig')).toBe('true');
      // runs again on a repo already moved: nothing breaks
      execFileSync('sh', ['-c', enableWorktreeConfigShellLines('').join('\n')], { cwd: fleet, encoding: 'utf8' });
      expect(git(fleet, 'rev-parse', '--is-inside-work-tree')).toBe('true');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('trees set up at the same moment wait for the shared config instead of failing on its lock', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wtc-'));
    try {
      const seed = join(root, 'seed'), bare = join(root, 'repo.git'); mkdirSync(seed);
      git(seed, 'init', '-q', '-b', 'main'); git(seed, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'seed');
      git(root, 'clone', '-q', '--bare', seed, bare);
      const trees = Array.from({ length: 8 }, (_, i) => join(root, `tree-${i}`)); for (const t of trees) git(bare, 'worktree', 'add', '-q', '--detach', t, 'main');
      writeFileSync(join(bare, 'config.lock'), ''); setTimeout(() => rmSync(join(bare, 'config.lock'), { force: true }), 300);
      const codes = await Promise.all(trees.map(t => Bun.spawn(['sh', '-c', enableWorktreeConfigShellLines(`-C "${t}"`).join('\n')]).exited));
      expect(codes).toEqual(trees.map(() => 0));
      expect(trees.map(t => git(t, 'rev-parse', '--is-inside-work-tree'))).toEqual(trees.map(() => 'true'));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('FLEET-CODEX-OUTPUT-SYMLINK', () => {
  test('the output path directory resolves through a symlink · a missing directory keeps the given path', () => {
    const root = mkdtempSync(join(tmpdir(), 'cop-'));
    try {
      const real = join(root, 'data', 'fleet-work');
      mkdirSync(real, { recursive: true });
      symlinkSync(real, join(root, 'fleet-work'));
      expect(canonicalOutputPath(join(root, 'fleet-work', 'result.md'))).toBe(join(realpathSync(real), 'result.md'));
      expect(canonicalOutputPath(join(root, 'nope', 'result.md'))).toBe(join(root, 'nope', 'result.md'));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
