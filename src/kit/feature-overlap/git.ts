// kit/feature-overlap git readers — read-only git over a repo the caller names (never a checkout, never a ref write).
//   changed files of a worktree (uncommitted included) · changed symbols of a head · merge-tree of two heads · head commit time.
// Every call has a timeout (policy git_timeout_ms) and returns null on any fault (the map then marks the fact unmeasured).
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';

export interface GitRun { readonly status: number | null; readonly out: string }
export type GitRunner = (cwd: string, args: readonly string[], timeoutMs: number) => GitRun;

export const spawnGit: GitRunner = (cwd, args, timeoutMs) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }); // not-policy: a buffer size, not a knob
  return { status: r.error ? null : r.status, out: String(r.stdout ?? '') };
};

/** `git merge-tree --write-tree --name-only -z --no-messages a b` → conflicted paths ([] = merges clean · null = not computed). */
export function parseMergeTree(run: GitRun): string[] | null {
  if (run.status === 0) return [];
  if (run.status !== 1) return null;
  const parts = run.out.split('\0');
  const names: string[] = [];
  for (const p of parts.slice(1)) { if (!p) break; names.push(p); }
  return [...new Set(names)].sort();
}

export function mergeTreeConflicts(git: GitRunner, repo: string, a: string, b: string, timeoutMs: number): string[] | null {
  return parseMergeTree(git(repo, ['merge-tree', '--write-tree', '--name-only', '-z', '--no-messages', a, b], timeoutMs));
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
