import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refreshUndoPatch } from './refresh-patch.js';

test('refreshes a take-out on main without changing the index or worktree and refuses a conflict', () => {
  const repo = mkdtempSync(join(tmpdir(), 'undo-refresh-test-'));
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr); return r.stdout;
  };
  try {
    git('init', '-q');
    const file = join(repo, 'product');
    writeFileSync(file, 'first\nrepair\nlast\n'); git('add', 'product'); git('commit', '-qm', 'base');
    writeFileSync(file, 'first\nremoved\nlast\n'); const patch = git('diff', '--full-index');
    writeFileSync(file, 'first\nrepair\nlast\nnew line\n'); git('add', 'product'); git('commit', '-qm', 'main');
    const main = git('rev-parse', 'HEAD').trim();
    writeFileSync(file, 'local work\n');
    const before = git('status', '--porcelain=v1');
    const refreshed = refreshUndoPatch(repo, main, patch);
    expect(refreshed).toContain('+removed');
    expect(git('status', '--porcelain=v1')).toBe(before);
    expect(readFileSync(file, 'utf8')).toBe('local work\n');
    writeFileSync(file, 'first\nconflicting\nlast\n'); git('add', 'product'); git('commit', '-qm', 'conflict');
    expect(refreshUndoPatch(repo, git('rev-parse', 'HEAD').trim(), patch)).toBeNull();
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
