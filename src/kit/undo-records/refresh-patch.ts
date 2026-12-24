import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/** Rebase a sealed take-out onto the collected commit without touching the checkout or its index.
 * Git may create blobs during a three-way apply, so those objects also belong to the disposable area. */
export function refreshUndoPatch(repo: string, commit: string, patch: string): string | null {
  if (!/^[a-f0-9]{40,64}$/u.test(commit)) throw new Error('expected a full commit hash');
  const temp = mkdtempSync(join(tmpdir(), 'undo-refresh-'));
  try {
    const locate = spawnSync('git', ['-C', repo, 'rev-parse', '--git-path', 'objects'], { encoding: 'utf8' });
    if (locate.status !== 0 || locate.error) throw new Error(locate.stderr || locate.error?.message || 'cannot locate git objects');
    const path = locate.stdout.trim();
    const objects = join(temp, 'objects');
    mkdirSync(objects);
    const env = { ...process.env, GIT_INDEX_FILE: join(temp, 'index'), GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: isAbsolute(path) ? path : resolve(repo, path) };
    const git = (args: string[], input?: string) => spawnSync('git', ['-C', repo, ...args], { env, input, encoding: 'utf8' });
    const tree = git(['read-tree', commit]);
    if (tree.status !== 0 || tree.error) throw new Error(tree.stderr || tree.error?.message || 'cannot read main tree');
    const apply = git(['apply', '--cached', '--3way', '--', '-'], patch);
    if (apply.error) throw apply.error;
    if (apply.status !== 0) return null;
    const diff = git(['diff', '--cached', '--binary', '--full-index', commit, '--']);
    if (diff.status !== 0 || diff.error) throw new Error(diff.stderr || diff.error?.message || 'cannot read refreshed patch');
    return diff.stdout.trim() ? diff.stdout : null;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
