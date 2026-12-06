import { realpathSync } from 'node:fs';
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

// SIDE-SERVE-GIT-STATUS-POLL: share a 30-second floor across all panes in a checkout.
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

interface WorktreeLabel {
  startedAt: number;
  running: boolean;
  label?: GitLabel;
}

export function createGitLabels(
  run: GitLabelRunner,
  now: () => number = () => performance.now(),
  resolveRoot: (cwd: string) => string | null = worktreeRoot,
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
      if (existing && (existing.running || checkedAt - existing.startedAt < REFRESH_MS)) continue;

      const entry: WorktreeLabel = { startedAt: now(), running: true, label: existing?.label };
      worktrees.set(root, entry);
      void (async () => {
        try {
          const label = await run(root);
          if (label) entry.label = label;
        } catch {
          // Keep the last answer and allow the next eligible listing to retry.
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
      for (const cwd of cwds) {
        if (!cwd) continue;
        const path = paths.get(cwd);
        if (path?.root) {
          const entry = worktrees.get(path.root);
          if (entry && (entry.running || at - entry.startedAt < REFRESH_MS)) continue;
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
