import { realpathSync, watch } from 'node:fs';
import { execGit } from '../git-fs/dirty.js';
import { findGitDir } from '../git-fs/locate.js';

export interface GitLabel {
  readonly branch: string;
  readonly ahead: number;
  readonly behind: number;
  readonly dirty: boolean;
  /** The resolved worktree root (null when git could not answer). */
  readonly root: string | null;
}

export type GitLabelRunner = (root: string) => Promise<GitLabel | null>;

// Recheck paths outside repositories occasionally; Git probes themselves are event-driven.
const REFRESH_MS = 30_000;

export interface GitLabels {
  /** Cache read only, so a pane listing never waits for Git. */
  labelFor(cwd: string): GitLabel | undefined;
  /** Request a background refresh for panes in a client listing. */
  refresh(cwds: readonly string[]): void;
}

function worktreeRoot(cwd: string): string | null {
  try { return findGitDir(realpathSync(cwd))?.root ?? null; }
  catch { return null; }
}

// Watch the checkout and its per-worktree/shared Git metadata. A failed watch never
// falls back to periodic git status; the cached answer remains available.
function watchWorktree(root: string, changed: () => void): () => void {
  const git = findGitDir(root);
  const dirs = new Set([root, ...(git ? [git.gitDir, git.commonGitDir] : [])]);
  const watchers: Array<{ close(): void }> = [];
  for (const dir of dirs) {
    try {
      const watcher = watch(dir, { recursive: true, persistent: false }, changed);
      watcher.on('error', () => { watcher.close(); });
      watchers.push(watcher);
    } catch { /* unsupported or inaccessible watch: keep the cached answer */ }
  }
  return () => { for (const watcher of watchers) watcher.close(); };
}

interface WorktreeLabel {
  running: boolean;
  dirty: boolean;
  close: () => void;
  label?: GitLabel;
}

export function createGitLabels(
  run: GitLabelRunner,
  now: () => number = () => performance.now(),
  resolveRoot: (cwd: string) => string | null = worktreeRoot,
  watchRoot: (root: string, changed: () => void) => () => void = watchWorktree,
): GitLabels {
  const worktrees = new Map<string, WorktreeLabel>();
  const paths = new Map<string, { root: string | null; checkedAt: number }>();
  const queue = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const drain = (): void => {
    timer = undefined;
    const cwds = [...queue];
    queue.clear();
    for (const cwd of cwds) {
      const checkedAt = now();
      const root = resolveRoot(cwd);
      paths.set(cwd, { root, checkedAt });
      if (!root) continue;
      const existing = worktrees.get(root);
      if (existing && (existing.running || !existing.dirty)) continue;

      const entry: WorktreeLabel = existing ?? { running: false, dirty: true, close: () => {} };
      if (!existing) {
        worktrees.set(root, entry);
        entry.close = watchRoot(root, () => { entry.dirty = true; });
      }
      entry.running = true;
      entry.dirty = false;
      void (async () => {
        try {
          const label = await run(root);
          if (label) entry.label = label;
        } catch {
          // Keep the last answer; a subsequent filesystem event permits a retry.
        } finally {
          entry.running = false;
        }
      })();
    }
  };
  return {
    labelFor(cwd) {
      const path = paths.get(cwd);
      return path?.root ? worktrees.get(path.root)?.label : undefined;
    },
    refresh(cwds) {
      const at = now();
      const active = new Set(cwds.map((cwd) => paths.get(cwd)?.root).filter((root): root is string => !!root));
      // New aliases have not been resolved yet, so defer eviction until the next listing.
      if (cwds.every((cwd) => paths.has(cwd))) {
        for (const [root, entry] of worktrees) if (!active.has(root)) { entry.close(); worktrees.delete(root); }
      }
      for (const cwd of cwds) {
        if (!cwd) continue;
        const path = paths.get(cwd);
        if (path?.root) {
          const entry = worktrees.get(path.root);
          if (entry && (entry.running || !entry.dirty)) continue;
        } else if (path && at - path.checkedAt < REFRESH_MS) {
          continue;
        }
        queue.add(cwd);
      }
      if (queue.size === 0 || timer !== undefined) return;
      timer = setTimeout(drain, 0);
      timer.unref?.();
    },
  };
}

const readWorktreeLabel: GitLabelRunner = async (root) => {
  const status = await execGit(root, ['--no-optional-locks', 'status', '--porcelain=v1', '--branch', '--untracked-files=no'], 5_000, 2 * 1024 * 1024);
  if (status === null) return null;                     // not a git repo, or git could not answer: no label
  const lines = status.split('\n');
  const header = (lines[0] ?? '').replace(/^## /, '');
  const dirty = lines.slice(1).some((row) => row.length > 0);
  let branch = header;
  let tracking = '';
  const split = header.indexOf('...');
  if (split >= 0) { branch = header.slice(0, split); tracking = header.slice(split + 3); }
  if (branch.startsWith('No commits yet on ')) branch = branch.slice('No commits yet on '.length);
  if (branch.endsWith(' (no branch)')) branch = 'HEAD';  // detached: the checked-out commit, not a branch name
  let ahead = 0;
  let behind = 0;
  const counts = /\[ahead (\d+)(?:, behind (\d+))?\]|\[behind (\d+)\]/.exec(tracking);
  if (counts) { ahead = Number(counts[1] ?? 0); behind = Number(counts[2] ?? counts[3] ?? 0); }
  return { branch, ahead, behind, dirty, root };
};

export const gitLabelRunner: GitLabelRunner = async (cwd) => {
  const root = worktreeRoot(cwd);
  return root ? readWorktreeLabel(root) : null;
};

export function gitLabelsOf(): GitLabels { return createGitLabels(readWorktreeLabel); }
