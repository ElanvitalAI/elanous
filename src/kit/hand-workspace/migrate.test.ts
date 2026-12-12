import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handWorkspaceStatus, loadHandWorkspacePolicy } from './index.js';
import { migrateHandWorkspace } from './migrate.js';

test('defers an active linked tree, then migrates it with its Git registration intact', () => {
  const hqRoot = mkdtempSync(join(tmpdir(), 'hand-migration-'));
  const source = join(hqRoot, 'worktrees', 'cell');
  const repo = join(hqRoot, 'repo');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    mkdirSync(repo);
    mkdirSync(join(hqRoot, 'worktrees'));
    git(repo, 'init');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-m', 'seed');
    git(repo, 'worktree', 'add', '--detach', source);
    // Source: R-TST9. The isolated migration fixture does not depend on the host disk floor.
    const policy = { ...loadHandWorkspacePolicy(), minFreeMb: 0 };
    const input = { hqRoot, homeDir: hqRoot, source, seat: 'HAND-TEST', destination: 'worktrees' as const, policy };
    const target = join(hqRoot, 'hands', input.seat, 'worktrees', 'cell');
    expect(migrateHandWorkspace(input)).toMatchObject({ target, outcome: 'planned' });
    expect(migrateHandWorkspace({ ...input, drained: true }, () => [join(source, 'nested')]).outcome).toBe('deferred');
    expect(existsSync(source)).toBe(true);
    expect(existsSync(target)).toBe(false);
    expect(migrateHandWorkspace({ ...input, drained: true }, () => []).outcome).toBe('moved');
    expect(git(target, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain('worktree ' + git(target, 'rev-parse', '--show-toplevel'));
    expect(existsSync(source)).toBe(false);
    expect(handWorkspaceStatus({ hqRoot, homeDir: hqRoot, policy, tmpStaleHours: 1 })).toMatchObject({ outsideRoot: [], unregistered: [] });
  } finally {
    rmSync(hqRoot, { recursive: true, force: true });
  }
});
