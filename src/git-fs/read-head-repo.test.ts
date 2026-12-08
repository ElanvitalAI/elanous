import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { commonGitDirOf, resolveRefSha, resolveRepoRefSha } from './read-head.js';

// #43912 must-fix: the judge butler passed the repo working dir as commonGitDir, so a normal
// (non-bare) checkout never found refs/remotes/origin/main and the pr-facts inputs went null.
function sh(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); // elanous-test-fixture
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

describe('resolveRepoRefSha — any repo shape', () => {
  const root = mkdtempSync(join(tmpdir(), 'read-head-repo-'));
  const repo = join(root, 'repo');
  sh(root, 'init', '-q', '-b', 'main', repo);
  sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one');
  const sha = sh(repo, 'rev-parse', 'HEAD');
  sh(repo, 'update-ref', 'refs/remotes/origin/main', sha);
  const wt = join(root, 'wt');
  sh(repo, 'worktree', 'add', '-q', '--detach', wt);
  const bare = join(root, 'bare.git');
  sh(root, 'clone', '-q', '--bare', repo, bare);
  sh(bare, 'update-ref', 'refs/remotes/origin/main', sha);

  test('the old call (working dir as commonGitDir) misses on a normal checkout', () => {
    expect(resolveRefSha({ commonGitDir: repo }, 'refs/remotes/origin/main')).toBeNull();
  });
  test('normal checkout resolves through <repo>/.git', () => {
    expect(commonGitDirOf(repo)).toBe(join(repo, '.git'));
    expect(resolveRepoRefSha(repo, 'refs/remotes/origin/main')).toBe(sha);
  });
  test('linked worktree resolves through the main .git', () => {
    expect(resolveRepoRefSha(wt, 'refs/remotes/origin/main')).toBe(sha);
  });
  test('bare repo resolves, including packed refs', () => {
    sh(bare, 'pack-refs', '--all');
    expect(resolveRepoRefSha(bare, 'refs/remotes/origin/main')).toBe(sha);
  });
  test('not a repo → null', () => {
    expect(resolveRepoRefSha(tmpdir(), 'refs/remotes/origin/main')).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });
});
