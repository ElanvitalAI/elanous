// kit/feature-overlap git readers — read-only git over a repo the caller names (never a checkout, never a ref write).
//   changed files of a worktree (uncommitted included) · changed symbols of a head · merge-tree of two heads · head commit time.
// Every call has a timeout (policy git_timeout_ms) and returns null on any fault (the map then marks the fact unmeasured).
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { memoizeGit } from '../hq-git-offload/index.js';

export interface GitRun { readonly status: number | null; readonly out: string }
/** `input` = stdin (a `--batch` read) · `noLazyFetch` = never fetch a missing object from the promisor remote (repo.git is a
 *  partial clone: a lookup of an absent PR head otherwise turns into a network fetch per sha). */
export interface GitCallOpts { readonly input?: string; readonly noLazyFetch?: boolean }
export type GitRunner = (cwd: string, args: readonly string[], timeoutMs: number, opts?: GitCallOpts) => GitRun;

const spawnGitRaw: GitRunner = (cwd, args, timeoutMs, opts) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, // not-policy: a buffer size, not a knob
    ...(opts?.input !== undefined ? { input: opts.input } : {}), ...(opts?.noLazyFetch ? { env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' } } : {}) });
  return { status: r.error ? null : r.status, out: String(r.stdout ?? '') };
};

// HQ-GIT-FETCH-OFFLOAD ②: a pure SHA-keyed read without stdin rides the shared git-read cache (kit/hq-git-offload).
const memoRead = memoizeGit((cwd: string, args: readonly string[], timeoutMs: number, opts?: GitCallOpts) => {
  const r = spawnGitRaw(cwd, args, timeoutMs, opts);
  return { status: r.status, stdout: r.out, stderr: '' };
});
export const spawnGit: GitRunner = (cwd, args, timeoutMs, opts) => {
  if (opts?.input !== undefined) return spawnGitRaw(cwd, args, timeoutMs, opts);
  const r = memoRead(cwd, args, timeoutMs, opts);
  return { status: r.status, out: r.stdout };
};

const SHA = /^[0-9a-f]{40}$/iu;
// 출처: ~41 bytes a sha on the argv — 256 keeps one call well under every platform's ARG_MAX (macOS 1 MB).
export const COMMIT_BATCH_ARGS = 256; // not-policy: an argv size bound, not a knob

/**
 * FED-SNAPSHOT-SINGLE-FLIGHT ④ — which of `shas` are commits here, and their commit times, in two git calls per batch of
 * {@link COMMIT_BATCH_ARGS} (one `cat-file --batch-check` · one `log --no-walk=unsorted --format=%H %ct`), never one
 * `cat-file -e` ⊕ one `log -1` per sha (12-02: the per-PR pair × every seat ran ~800% git CPU on mshq). No lazy fetch.
 * Result: sha (lower case) → commit time ms (null = present but unreadable time). Absent = not a commit here (or git failed).
 */
export function commitTimesBatch(git: GitRunner, repo: string, shas: readonly string[], timeoutMs: number): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const want = [...new Set(shas.map(s => s.toLowerCase()).filter(s => SHA.test(s)))];
  for (let i = 0; i < want.length; i += COMMIT_BATCH_ARGS) {
    const chunk = want.slice(i, i + COMMIT_BATCH_ARGS);
    const check = git(repo, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], timeoutMs, { input: `${chunk.join('\n')}\n`, noLazyFetch: true });
    if (check.status !== 0) continue;
    const commits = check.out.split('\n').map(l => l.trim().split(' ')).filter(p => p[1] === 'commit' && SHA.test(p[0] ?? '')).map(p => p[0]!.toLowerCase());
    if (!commits.length) continue;
    for (const c of commits) out.set(c, null);
    const log = git(repo, ['log', '--no-walk=unsorted', '--format=%H %ct', ...commits], timeoutMs, { noLazyFetch: true });
    if (log.status !== 0) continue;
    for (const line of log.out.split('\n')) {
      const [h, t] = line.trim().split(' ');
      const sec = Number(t);
      if (h && out.has(h.toLowerCase()) && Number.isFinite(sec) && sec > 0) out.set(h.toLowerCase(), sec * 1000);
    }
  }
  return out;
}

/** The synced local PR refs under `refPrefix` in one `for-each-ref` (PR number → head sha) — never one rev-parse per PR. */
export function localPrRefHeads(git: GitRunner, repo: string, timeoutMs: number, refPrefix = 'refs/remotes/origin/pr'): Map<number, string> | null {
  const prefix = refPrefix.replace(/\/+$/u, '');
  const r = git(repo, ['for-each-ref', '--format=%(objectname) %(refname)', `${prefix}/`], timeoutMs);
  if (r.status !== 0) return null;
  const heads = new Map<number, string>();
  for (const line of r.out.split('\n')) {
    const [sha, ref] = line.trim().split(' ');
    const n = ref?.startsWith(`${prefix}/`) ? Number(ref.slice(prefix.length + 1)) : NaN;
    if (sha && SHA.test(sha) && Number.isInteger(n) && n > 0) heads.set(n, sha);
  }
  return heads;
}

/** `git merge-tree --write-tree --name-only -z --no-messages a b` → conflicted paths ([] = merges clean · null = not computed). */
export function parseMergeTree(run: GitRun): string[] | null {
  if (run.status === 0) return [];
  if (run.status !== 1) return null;
  const parts = run.out.split('\0');
  const names: string[] = [];
  for (const p of parts.slice(1)) { if (!p) break; names.push(p); }
  // git also exits 1 when it does not hold one of the two commits, and then names no path: that is not a clean merge
  return names.length ? [...new Set(names)].sort() : null;
}

export function mergeTreeConflicts(git: GitRunner, repo: string, a: string, b: string, timeoutMs: number): string[] | null {
  return parseMergeTree(git(repo, ['merge-tree', '--write-tree', '--name-only', '-z', '--no-messages', a, b], timeoutMs));
}

/** TRAIN-MANAGER-HEAD-SYMBOLS: merge-tree of two heads is a function of the two shas alone — cached per ordered pair (a failed /
 *  unknown exit is never cached · [] = merges clean is a real answer). Live 12-09 20:0x: 40 pairs ≈ 4 of an 8-minute tick. */
export function cachedMergeTreeConflicts(git: GitRunner, repo: string, a: string, b: string, timeoutMs: number, cache: HeadFilesCache | null): string[] | null {
  const key = `${a.toLowerCase()}:${b.toLowerCase()}`;
  const cacheable = cache !== null && SHA.test(a) && SHA.test(b);
  if (cacheable) { const hit = cache.get(key); if (hit) return [...hit]; }
  const r = mergeTreeConflicts(git, repo, a, b, timeoutMs);
  if (r && cacheable) cache.set(key, r);
  return r;
}

const DECL = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|def)\s+([A-Za-z_$][\w$]*)/u;
const METHOD = /^(?:(?:public|private|protected|static|readonly|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^={]+)?\{\s*$/u;

/** The changed declarations of a unified diff (`git diff -U0`): `path#name` for each added / removed line that declares a
 *  function · class · interface · type · enum · const (or a method header), and each hunk header's enclosing function. */
export function changedSymbols(diff: string): string[] {
  const out = new Set<string>();
  let file: string | null = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { const p = line.slice(4).trim(); file = p === '/dev/null' ? file : p.replace(/^b\//u, ''); continue; }
    if (line.startsWith('--- ')) { const p = line.slice(4).trim(); if (p !== '/dev/null') file = p.replace(/^a\//u, ''); continue; }
    if (!file) continue;
    if (line.startsWith('@@')) {
      const ctx = line.replace(/^@@[^@]*@@\s?/u, '').trim();
      const m = DECL.exec(ctx);
      if (m) out.add(`${file}#${m[1]}`);
      continue;
    }
    if ((line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---')) {
      const body = line.slice(1).trim();
      const m = DECL.exec(body) ?? METHOD.exec(body);
      if (m && !['if', 'for', 'while', 'switch', 'catch', 'return', 'function'].includes(m[1]!)) out.add(`${file}#${m[1]}`);
    }
  }
  return [...out].sort();
}

export function headSymbols(git: GitRunner, repo: string, base: string, head: string, timeoutMs: number): string[] | null {
  const mb = git(repo, ['merge-base', base, head], timeoutMs);
  if (mb.status !== 0 || !mb.out.trim()) return null;
  const d = git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', mb.out.trim(), head], timeoutMs);
  return d.status === 0 ? changedSymbols(d.out) : null;
}

/** TRAIN-MANAGER-HEAD-SYMBOLS (OP 12-09 20:0x KST): a head's changed symbols keyed by its sha alone — the diff is from the
 *  merge-base, so a forward-moving main leaves it unchanged (the same rule as {@link prHeadFiles}). `cached` = answered without git
 *  (the caller's symbol budget only pays for real git work). A failed read is never cached. */
export function prHeadSymbols(git: GitRunner, repo: string, base: string, head: string, timeoutMs: number, cache: HeadFilesCache | null): { symbols: string[] | null; cached: boolean } {
  const key = head.toLowerCase();
  const cacheable = cache !== null && SHA.test(key);
  if (cacheable) { const hit = cache.get(key); if (hit) return { symbols: [...hit], cached: true }; }
  const symbols = headSymbols(git, repo, base, head, timeoutMs);
  if (symbols && cacheable) cache.set(key, symbols);
  return { symbols, cached: false };
}

export function hasCommit(git: GitRunner, repo: string, sha: string, timeoutMs: number): boolean {
  return git(repo, ['cat-file', '-e', `${sha}^{commit}`], timeoutMs).status === 0;
}

/** Fetch a PR head into the object store only (no ref is written: FETCH_HEAD only). */
export function fetchPrHead(git: GitRunner, repo: string, pr: number, timeoutMs: number): boolean {
  return git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `refs/pull/${pr}/head`], timeoutMs).status === 0;
}

/** LATEST-LOCAL-GIT-SOURCE: read a synced local PR ref (`<prRefPrefix>/<pr>`) without network or gh. */
export function localPrRefHead(git: GitRunner, repo: string, pr: number, timeoutMs: number, refPrefix = 'refs/remotes/origin/pr'): string | null {
  const ref = `${refPrefix.replace(/\/+$/, '')}/${pr}`;
  const r = git(repo, ['rev-parse', '--verify', ref], timeoutMs);
  const sha = r.status === 0 ? r.out.trim() : '';
  return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}

/** LATEST-LOCAL-GIT-SOURCE: changed files of a PR head vs `base` (`git diff --name-only <base>...<rev>`, 0 network/gh). */
export function localPrDiffFiles(git: GitRunner, repo: string, base: string, rev: string, timeoutMs: number): string[] | null {
  const r = git(repo, ['diff', '--name-only', `${base}...${rev}`], timeoutMs);
  if (r.status !== 0) return null;
  return [...new Set(r.out.split('\n').map(s => s.trim()).filter(Boolean))].sort();
}

/** TRAIN-MANAGER-HEAD-FILES (12-09 18:3x KST): a PR's changed files keyed by its HEAD sha alone. `base...rev` is the diff from the
 *  merge-base, so a main that only moved forward (squash lands) leaves the answer unchanged — keying on (main, head) missed on
 *  every land and re-ran one `git diff` per open PR each tick (~560 PRs · 11+ min under load · the train-manager tick outran its
 *  30-min run timeout and its tick-lock). The cache is the caller's (TTL-bounded); a failed diff is never cached. */
export interface HeadFilesCache { get(head: string): readonly string[] | undefined; set(head: string, files: readonly string[]): void }
export function prHeadFiles(git: GitRunner, repo: string, base: string, rev: string, timeoutMs: number, cache: HeadFilesCache | null): string[] | null {
  const key = rev.toLowerCase();
  const cacheable = cache !== null && SHA.test(key);
  if (cacheable) { const hit = cache.get(key); if (hit) return [...hit]; }
  const files = localPrDiffFiles(git, repo, base, rev, timeoutMs);
  if (files && cacheable) cache.set(key, files);
  return files;
}

export function commitTimeMs(git: GitRunner, repo: string, rev: string, timeoutMs: number): number | null {
  const r = git(repo, ['log', '-1', '--format=%ct', rev], timeoutMs);
  const s = Number(r.out.trim());
  return r.status === 0 && Number.isFinite(s) && s > 0 ? s * 1000 : null;
}

/** A worktree's own change set vs `base` (committed since the merge-base ⊕ staged ⊕ unstaged ⊕ untracked) and the newest
 *  change time (file mtimes of that set · the HEAD commit time). null = not a readable worktree. */
export function worktreeDiff(git: GitRunner, wt: string, base: string, timeoutMs: number): { files: string[]; changedMs: number | null; commitMs: number | null } | null {
  const mb = git(wt, ['merge-base', base, 'HEAD'], timeoutMs);
  const from = mb.status === 0 && mb.out.trim() ? mb.out.trim() : null;
  const committed = from ? git(wt, ['diff', '--name-only', from, 'HEAD'], timeoutMs) : { status: 0, out: '' };
  const work = git(wt, ['diff', '--name-only', 'HEAD'], timeoutMs);
  const untracked = git(wt, ['ls-files', '--others', '--exclude-standard'], timeoutMs);
  if (committed.status !== 0 || work.status !== 0 || untracked.status !== 0) return null;
  const files = [...new Set([committed.out, work.out, untracked.out].flatMap(o => o.split('\n').map(s => s.trim()).filter(Boolean)))].sort();
  let changedMs: number | null = null;
  for (const f of [...work.out.split('\n'), ...untracked.out.split('\n')].map(s => s.trim()).filter(Boolean)) {
    try { const m = statSync(join(wt, f)).mtimeMs; if (changedMs === null || m > changedMs) changedMs = m; } catch { /* deleted file */ }
  }
  return { files, changedMs, commitMs: commitTimeMs(git, wt, 'HEAD', timeoutMs) };
}
