import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { liveWatch } from '../util/live-watch.js';
import { watchTree } from '../util/tree-watch.js';
import { basename, dirname, join } from 'node:path';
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

// The least time between two looks at one path: a path outside repositories, and a checkout that keeps changing.
// SIDE-GIT-LABEL-STORM: a checkout written to all the time (a seat with builds and worktrees below it) reports a change on every
// listing; it is probed once per gap, and its last change is still answered, at most one gap late.
const REFRESH_MS = 30_000;

export interface GitLabels {
  /** Cache read only, so a pane listing never waits for Git. */
  labelFor(cwd: string): GitLabel | undefined;
  /** Request a background refresh for panes in a client listing. */
  refresh(cwds: readonly string[]): void;
}

function worktreeRoot(cwd: string): string | null {
  try {
    // A `.git` without a HEAD is no repository: Git looks further up, and so does the label. One left in /tmp made a checkout of all of /tmp (12-28).
    for (let git = findGitDir(realpathSync(cwd)); git; git = dirname(git.root) === git.root ? null : findGitDir(dirname(git.root))) {
      if (existsSync(join(git.gitDir, 'HEAD'))) return git.root;
    }
    return null;
  } catch { return null; }
}

// What a label is made of inside a Git folder. The rest (objects, other worktrees, audit refs, FETCH_HEAD, lock files) changes for every
// checkout of a shared repository and says nothing about this one.
const LABEL_FILE = /^(?:HEAD|index|config|config\.worktree|packed-refs|refs\/(?:heads|remotes)(?:\/.*)?)$/;

export interface LabelWatch { readonly dir: string; readonly recursive: boolean; readonly matters: (file: string) => boolean }
// One watch per top folder, told of everything below it. Not one per folder: a seat keeps hundreds of checkouts under `.claude/wt`, and on 12-26 a watch for
// every folder of every one of them kept this server in readdir and macOS' file-event service at a full core from the install on. A folder that begins with a dot is
// looked at itself, not below; what is written there and counts for Git shows with the next write to the index.
const topFolders = (root: string): string[] => {
  try { return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).filter(name => name !== '.git' && name !== 'node_modules'); }
  catch { return []; }
};
const topWatch = (root: string, name: string): LabelWatch => ({ dir: join(root, name), recursive: !name.startsWith('.'), matters: file => file !== '.git' });

/** The folders whose changes can change the label of `root`, each with the paths below it that count. */
export function labelWatches(root: string, git: { gitDir: string; commonGitDir: string } | null): LabelWatch[] {
  const inGit = (prefix: string) => (file: string): boolean => LABEL_FILE.test(`${prefix}${file}`);
  // Never recursively watch the checkout root: the main worktree's shared .git folder lives below it.
  const work: LabelWatch[] = [{ dir: root, recursive: false, matters: file => file !== '.git' }, ...topFolders(root).map(name => topWatch(root, name))];
  if (!git) return work;
  // `refs` and not `refs/remotes`: a repository gets that folder with its first fetch, after the watch began.
  const ownGit = { dir: git.gitDir, recursive: false, matters: inGit('') };
  const commonGit = { dir: git.commonGitDir, recursive: false, matters: (file: string) => /^(?:config|packed-refs)$/.test(file) };
  return [...work, ownGit, ...(git.gitDir === git.commonGitDir ? [] : [commonGit]),
    { dir: join(git.commonGitDir, 'refs'), recursive: true, matters: inGit('refs/') }];
}

/** Ends the watch. `ready`: the first look at the label waits for it, so no change falls between the look and the watch. */
type RootWatch = (() => void) & { readonly ready?: Promise<unknown> };

// Watch the checkout and the Git metadata its label is made of. A failed watch never
// falls back to periodic git status; the cached answer remains available.
function watchWorktree(root: string, changed: () => void): RootWatch {
  const watchers = new Map<string, { close(): void }>();
  const trees: Array<Promise<void>> = [];
  let closed = false, starting = true;
  const attach = ({ dir, recursive, matters }: LabelWatch): void => {
    if (closed || watchers.has(dir)) return;
    try {
      const told = (_event: string, file: string | null): void => {
        // A top folder made later is watched from then on; one that went away is forgotten, so that it can come back.
        if (dir === root) {
          const now = new Set(topFolders(root));
          for (const [seen, old] of watchers) if (dirname(seen) === root && basename(seen) !== '.git' && !now.has(basename(seen))) { old.close(); watchers.delete(seen); }
          for (const name of now) attach(topWatch(root, name));
        }
        if (file === null || matters(file)) changed();
      };
      const tree = recursive ? watchTree(dir, told) : undefined;
      if (tree && starting) trees.push(tree.ready);
      const watcher = tree ?? liveWatch(dir, { persistent: false }, told);
      watcher.on('error', () => { watcher.close(); if (watchers.get(dir) === watcher) watchers.delete(dir); });
      watchers.set(dir, watcher);
    } catch { /* unsupported or inaccessible watch: keep the cached answer */ }
  };
  for (const watch of labelWatches(root, findGitDir(root))) attach(watch);
  starting = false;
  return Object.assign(() => { closed = true; for (const watcher of watchers.values()) watcher.close(); }, { ready: Promise.all(trees) });
}

interface WorktreeLabel {
  running: boolean;
  dirty: boolean;
  /** When the last probe started. */
  probedAt: number;
  /** The one look due when the gap ends, so a change inside it shows without another listing. */
  due?: ReturnType<typeof setTimeout>;
  close: RootWatch;
  label?: GitLabel;
}

export function createGitLabels(
  run: GitLabelRunner,
  now: () => number = () => performance.now(),
  resolveRoot: (cwd: string) => string | null = worktreeRoot,
  watchRoot: (root: string, changed: () => void) => RootWatch = watchWorktree,
  probeGapMs: number = REFRESH_MS,
): GitLabels {
  const worktrees = new Map<string, WorktreeLabel>();
  const paths = new Map<string, { root: string | null; checkedAt: number }>();
  const queue = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const resting = (entry: WorktreeLabel): boolean => entry.running || !entry.dirty || now() - entry.probedAt < probeGapMs;
  const scheduleChange = (cwd: string, entry: WorktreeLabel): void => {
    if (!entry.dirty || entry.running || entry.due !== undefined) return;
    const delay = Math.max(0, probeGapMs - (now() - entry.probedAt));
    entry.due = setTimeout(() => {
      entry.due = undefined;
      entry.probedAt = -Infinity;
      queue.add(cwd);
      drain();
    }, delay);
    entry.due.unref?.();
  };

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
      if (existing && resting(existing)) continue;

      const entry: WorktreeLabel = existing ?? { running: false, dirty: true, probedAt: 0, close: () => {} };
      if (!existing) {
        worktrees.set(root, entry);
        entry.close = watchRoot(root, () => { entry.dirty = true; scheduleChange(cwd, entry); });
      }
      clearTimeout(entry.due);
      entry.due = undefined;
      entry.running = true;
      entry.dirty = false;
      entry.probedAt = now();
      void (async () => {
        try {
          if (entry.close.ready) await entry.close.ready;
          const label = await run(root);
          if (label) entry.label = label;
        } catch {
          // Keep the last answer; a subsequent filesystem event permits a retry.
        } finally {
          entry.running = false;
          scheduleChange(cwd, entry);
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
        for (const [root, entry] of worktrees) if (!active.has(root)) { entry.close(); clearTimeout(entry.due); worktrees.delete(root); }
      }
      for (const cwd of cwds) {
        if (!cwd) continue;
        const path = paths.get(cwd);
        if (path?.root) {
          const entry = worktrees.get(path.root);
          if (entry && resting(entry)) {
            if (entry.dirty && !entry.running && entry.due === undefined) {
              // a timer may fire a fraction of a millisecond early: the gap is over because it fired, not by the clock
              entry.due = setTimeout(() => { entry.due = undefined; entry.probedAt = -Infinity; queue.add(cwd); drain(); }, probeGapMs - (at - entry.probedAt));
              entry.due.unref?.();
            }
            continue;
          }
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
