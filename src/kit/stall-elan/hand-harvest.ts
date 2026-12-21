import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Snapshot { cwd: string; head: string; tree: string; index: string; heads: string; ref: string; sha: string }

// Preserve even a staged edit subsequently undone in the worktree. Never move HEAD or write the hand's index.
function inspect(cwd: string, timeout: number) {
  const dir = mkdtempSync(join(tmpdir(), 'hand-reap-'));
  try {
    const file = join(dir, 'index');
    const git = (...args: string[]) => execFileSync('git', args, { cwd, timeout, encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: file, GIT_TERMINAL_PROMPT: '0' } }).trim();
    const source = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], { cwd, timeout, encoding: 'utf8' }).trim();
    copyFileSync(source, file);
    const head = git('rev-parse', 'HEAD'), index = git('write-tree');
    git('add', '-A');
    const tree = git('write-tree');
    const heads = git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', '--exclude=refs/heads/OP/harvest');
    return { cwd, head, index, tree, heads };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function harvest(hub: string, paths: string[], branch: string, timeout: number): Snapshot[] {
  if (!paths.length) throw Error('No verified hand checkout');
  return paths.map((cwd, i) => {
    const s = inspect(cwd, timeout);
    const git = (...args: string[]) => execFileSync('git', args, { cwd, timeout, encoding: 'utf8' }).trim();
    const ref = 'refs/heads/' + branch + (i ? '-tree-' + i : '');
    git('check-ref-format', ref);
    const staged = git('commit-tree', s.index, '-p', s.head, '-m', 'WIP index ' + branch);
    // One archive commit retains every tip. The commit message maps original refs to their SHAs.
    const parents = new Set(s.heads.split('\n').filter(Boolean).map(line => line.split(' ')[0]!));
    const previous = git('ls-remote', '--refs', hub, ref).split('\t')[0];
    if (previous) { git('fetch', '--no-write-fetch-head', hub, ref); parents.add(previous); }
    const sha = git('commit-tree', s.tree, '-p', staged, ...[...parents].flatMap(p => ['-p', p]), '-m', 'WIP ' + branch + '\n' + s.heads);
    git('push', hub, sha + ':' + ref);
    return { ...s, ref, sha };
  });
}

export function verified(hub: string, rows: Snapshot[], timeout: number) {
  return rows.length > 0 && rows.every(({ ref, sha, ...before }) =>
    execFileSync('git', ['ls-remote', '--refs', hub, ref], { timeout, encoding: 'utf8' }).trim() === sha + '\t' + ref &&
    JSON.stringify(inspect(before.cwd, timeout)) === JSON.stringify(before));
}
