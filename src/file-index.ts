// ── File index — fuzzy path search + git ls-files loader ──
//
// Matching and base ranking come from `fuzzysort` (MIT · github.com/farzher/fuzzysort).
// This file adds only a thin adapter on top of it:
//
//   - smart-case: an all-lowercase query ignores case, any uppercase letter makes
//     the match case-sensitive; every query character must appear in order
//   - a light penalty for paths containing `test`, so near-ties favour source files
//   - a position-normalized score (0 = best, larger = worse, never above 1)
//   - progressive loading that yields to the event loop and answers queries over
//     the part that is already indexed
//   - an empty query lists the first path segments (what `@` alone can pick from)
//
// Below the adapter:
//   - `loadFileList(cwd)` — git ls-files (tracked + untracked non-ignored)
//     with a walk fallback for non-git dirs
//   - `FileIndexCache` — mtime-watched snapshot with a 5s floor for
//     untracked refresh. Drop-in for dashboard onAtCandidates.

import { statSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { go as fuzzyGo, prepare as fuzzyPrepare, type Prepared } from 'fuzzysort';
import { runGitCommand } from './git-fs/runner.js';

export type SearchResult = {
  path: string;
  score: number;
};

/** Cap on the first-segment list returned for an empty query. */
const TOP_LEVEL_LIMIT = 100;
/** Longer queries are cut to this many characters. */
const MAX_QUERY_LEN = 64;
/** Time slice of synchronous indexing work before yielding to the event loop. */
const CHUNK_MS = 4;

type Hit = { path: string; rank: number };

export class FileIndex {
  private paths: string[] = [];
  private prepared: Prepared[] = [];
  private seen = new Set<string>();
  private topLevel: SearchResult[] | null = null;
  /** Bumped on every (re)load so an older async load stops feeding the index. */
  private generation = 0;

  loadFromFileList(fileList: string[]): void {
    this.reset();
    for (const p of fileList) this.add(p);
  }

  loadFromFileListAsync(fileList: string[]): { queryable: Promise<void>; done: Promise<void> } {
    this.reset();
    const gen = this.generation;
    let markQueryable!: () => void;
    const queryable = new Promise<void>((resolve) => { markQueryable = resolve; });
    const done = (async () => {
      let i = 0;
      while (i < fileList.length && gen === this.generation) {
        const sliceStart = performance.now();
        while (i < fileList.length && performance.now() - sliceStart < CHUNK_MS) this.add(fileList[i++]!);
        markQueryable();
        if (i < fileList.length) await yieldToEventLoop();
      }
      markQueryable();
    })();
    return { queryable, done };
  }

  /** Number of paths searchable right now (after de-duplication). */
  size(): number {
    return this.paths.length;
  }

  search(query: string, limit: number): SearchResult[] {
    if (limit <= 0 || this.paths.length === 0) return [];
    if (query.length === 0) return this.topLevelEntries().slice(0, limit);
    const q = query.slice(0, MAX_QUERY_LEN);
    const caseSensitive = q !== q.toLowerCase();
    // Ask the matcher for a window wider than `limit`: the in-order check and the
    // test-path penalty can reorder or drop its top hits. Fall back to all matches
    // when the window was too narrow.
    // A case-sensitive query narrows the pool up front (plain scan), then ranks all of it.
    const pool = caseSensitive ? this.prepared.filter((t) => matchesInOrder(q, t.target, true)) : this.prepared;
    const window = caseSensitive ? 0 : limit * 8 + 64;
    let { hits, total } = this.collect(q, pool, caseSensitive, window);
    if (window > 0 && hits.length < limit && total > window) ({ hits } = this.collect(q, pool, caseSensitive, 0));
    hits.sort(compareHits);
    const top = hits.slice(0, limit);
    const n = top.length;
    return top.map((h, i) => ({ path: h.path, score: n <= 1 ? 0 : i / n }));
  }

  private collect(q: string, pool: readonly Prepared[], caseSensitive: boolean, cap: number): { hits: Hit[]; total: number } {
    const results = fuzzyGo(q, pool, { threshold: 0, limit: cap });
    const hits: Hit[] = [];
    for (const r of results) {
      if (!matchesInOrder(q, r.target, caseSensitive)) continue;
      const testPenalty = /test/i.test(r.target) ? 0.02 : 0;
      hits.push({ path: r.target, rank: r.score - testPenalty });
    }
    return { hits, total: results.total };
  }

  private add(p: string): void {
    if (!p || this.seen.has(p)) return;
    this.seen.add(p);
    this.paths.push(p);
    this.prepared.push(fuzzyPrepare(p));
    this.topLevel = null;
  }

  private reset(): void {
    this.generation++;
    this.paths = [];
    this.prepared = [];
    this.seen = new Set();
    this.topLevel = null;
  }

  /** First path segments, shortest first then alphabetical. */
  private topLevelEntries(): SearchResult[] {
    if (this.topLevel) return this.topLevel;
    const names = new Set<string>();
    for (const p of this.paths) {
      const slash = p.indexOf('/');
      names.add(slash === -1 ? p : p.slice(0, slash));
    }
    this.topLevel = [...names]
      .sort((a, b) => a.length - b.length || compareStrings(a, b))
      .slice(0, TOP_LEVEL_LIMIT)
      .map((path) => ({ path, score: 0 }));
    return this.topLevel;
  }
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Higher matcher rank first; shorter path, then alphabetical, break ties. */
function compareHits(a: Hit, b: Hit): number {
  return b.rank - a.rank || a.path.length - b.path.length || compareStrings(a.path, b.path);
}

/** Every query character appears in `target` in the same order (smart-case aware). */
function matchesInOrder(query: string, target: string, caseSensitive: boolean): boolean {
  const hay = caseSensitive ? target : target.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  let from = 0;
  for (const ch of needle) {
    const at = hay.indexOf(ch, from);
    if (at === -1) return false;
    from = at + ch.length;
  }
  return true;
}

/** Resolves on the next macrotask turn (no timer delay). */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

// ── Loader: git ls-files + untracked merge + walk fallback ────────

const GIT_LS_TIMEOUT_MS = 3000;
/** Hard cap on walk-fallback results — one chat session shouldn't
 *  stall opening a picker in a node_modules-sized tree. git repos
 *  don't hit this (ls-files is O(tracked) and fast). */
const WALK_HARD_CAP = 50_000;

const WALK_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.turbo',
  'dist',
  'build',
  '.cache',
  '.vscode',
  '.idea',
  '.DS_Store',
  'target',      // Rust
  '__pycache__',
  '.venv',
  'venv',
]);

export interface LoadedFileList {
  paths: string[];
  source: 'git' | 'walk' | 'git-only';
  gitIndexMtimeMs: number | null;
}

/** Load file list rooted at `cwd`. Tries `git ls-files` first (fast,
 *  gitignore-aware). Falls back to a depth-limited directory walk when
 *  the dir isn't a git checkout. Paths are relative to `cwd` with
 *  POSIX separators (so the index and the UI share one normalization). */
export function loadFileList(cwd: string): LoadedFileList {
  const tracked = runGit(['ls-files', '-z'], cwd);
  if (tracked !== null) {
    const untracked = runGit(
      ['ls-files', '--others', '--exclude-standard', '-z'],
      cwd,
    ) ?? '';
    const paths: string[] = [];
    const seen = new Set<string>();
    appendNulSeparated(tracked, paths, seen);
    appendNulSeparated(untracked, paths, seen);
    return {
      paths,
      source: untracked.length > 0 ? 'git' : 'git-only',
      gitIndexMtimeMs: gitIndexMtime(cwd),
    };
  }
  // Non-git: depth-limited walk with skip-dirs.
  const paths = walkSync(cwd, WALK_HARD_CAP);
  return { paths, source: 'walk', gitIndexMtimeMs: null };
}

function runGit(args: string[], cwd: string): string | null {
  try {
    const result = runGitCommand(cwd, args, {
      timeout: GIT_LS_TIMEOUT_MS,
      encoding: 'utf8',
      // Discard stderr — `not a git repo` is an expected fall-through,
      // the stdout value (empty + non-zero status) tells us everything.
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status !== 0) return null;
    return result.stdout;
  } catch {
    return null;
  }
}

function appendNulSeparated(
  raw: string,
  out: string[],
  seen: Set<string>,
): void {
  if (!raw) return;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) === 0) {
      if (i > start) {
        const p = raw.slice(start, i);
        if (!seen.has(p)) {
          seen.add(p);
          out.push(p);
        }
      }
      start = i + 1;
    }
  }
  if (start < raw.length) {
    const p = raw.slice(start);
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
}

function gitIndexMtime(cwd: string): number | null {
  try {
    const s = statSync(join(cwd, '.git', 'index'));
    return Math.floor(s.mtimeMs);
  } catch {
    return null;
  }
}

/** Simple BFS-ish walk. Returns POSIX-relative paths, skipping common
 *  build/dep directories and anything starting with `.`. Capped at
 *  `hardCap` entries so a gigantic tree doesn't stall the first search. */
function walkSync(root: string, hardCap: number): string[] {
  const out: string[] = [];
  const stack: string[] = ['.'];
  while (stack.length > 0 && out.length < hardCap) {
    const rel = stack.pop()!;
    const abs = rel === '.' ? root : join(root, rel);
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      if (WALK_SKIP_DIRS.has(name)) continue;
      const childRel = rel === '.' ? name : rel + '/' + name;
      const childAbs = join(abs, name);
      let st;
      try {
        st = statSync(childAbs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        stack.push(childRel);
      } else if (st.isFile()) {
        out.push(childRel);
        if (out.length >= hardCap) break;
      }
    }
  }
  return out;
}

// ── FileIndexCache: stateful snapshot with mtime watch + 5s floor ──

export interface FileIndexCacheOpts {
  /** Working directory root. Paths in the index are relative to this. */
  cwd: string;
  /** Seconds to wait after a successful refresh before another full
   *  reload (unless git index mtime changes). Default 5s. */
  refreshFloorMs?: number;
  /** Override for tests. */
  now?: () => number;
}

const DEFAULT_REFRESH_FLOOR_MS = 5000;

/** Snapshot-caching wrapper around FileIndex. Safe to construct eagerly
 *  at startup; `maybeRefresh()` is cheap (one stat call when git-backed,
 *  one monotonic time check otherwise) and is the intended entry point
 *  before each search. */
export class FileIndexCache {
  private readonly cwd: string;
  private readonly refreshFloorMs: number;
  private readonly now: () => number;
  private index = new FileIndex();
  private lastLoadedAt = 0;
  private lastGitIndexMtime: number | null = null;
  private lastSource: LoadedFileList['source'] | 'empty' = 'empty';

  constructor(opts: FileIndexCacheOpts) {
    this.cwd = opts.cwd;
    this.refreshFloorMs = opts.refreshFloorMs ?? DEFAULT_REFRESH_FLOOR_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  /** Reload when either: (a) git `.git/index` mtime moved (tracked
   *  changed), or (b) refreshFloorMs elapsed since the last reload
   *  (catches untracked file adds). Sync for now — loadFileList is
   *  O(ls-files) which is single-digit ms on most repos. */
  maybeRefresh(): void {
    const now = this.now();
    const gitMtime = gitIndexMtime(this.cwd);

    // First load or explicit miss.
    if (this.lastSource === 'empty') {
      this.reload();
      return;
    }

    // git index moved → tracked file set changed. Reload.
    if (gitMtime !== null && gitMtime !== this.lastGitIndexMtime) {
      this.reload();
      return;
    }

    // Floor elapsed → pick up untracked file adds.
    if (now - this.lastLoadedAt >= this.refreshFloorMs) {
      this.reload();
      return;
    }
  }

  /** Unconditional reload. Exposed for `/file-index reload` slash + tests. */
  reload(): void {
    const loaded = loadFileList(this.cwd);
    this.index.loadFromFileList(loaded.paths);
    this.lastLoadedAt = this.now();
    this.lastGitIndexMtime = loaded.gitIndexMtimeMs;
    this.lastSource = loaded.source;
  }

  search(query: string, limit: number): SearchResult[] {
    return this.index.search(query, limit);
  }

  size(): number {
    return this.index.size();
  }

  status(): { source: string; count: number; gitIndexMtimeMs: number | null; lastLoadedAt: number } {
    return {
      source: this.lastSource,
      count: this.index.size(),
      gitIndexMtimeMs: this.lastGitIndexMtime,
      lastLoadedAt: this.lastLoadedAt,
    };
  }
}

/** Convert a POSIX-relative path back to the absolute form the host
 *  needs for attachment tokenization. Kept as a helper so the dashboard
 *  doesn't need to know about path internals. */
export function absolutize(relPath: string, cwd: string): string {
  return join(cwd, relPath.split('/').join(sep));
}

/** Compute the relative path for display. Mirrors what the index stores
 *  so highlight positions line up. */
export function relativize(absPath: string, cwd: string): string {
  return relative(cwd, absPath).split(sep).join('/');
}
