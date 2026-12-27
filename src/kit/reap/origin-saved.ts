// REAP-ASKS-ORIGIN — «is this work saved?» is asked of origin itself. 12-22: on the worker whose disk was full, git's saved copies of the
// remote branches said all 88 finished folders were pushed; origin itself had 20 on a branch, 42 on a pull request and 20 nowhere.
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { HandWtAgeDeps } from './hand-wt-age.js';

export type OriginAnswer = 'saved' | 'only-here' | 'unasked';
export type AskOrigin = (tree: string, starts: readonly string[]) => OriginAnswer;

const lines = (s: string): string[] => s.split('\n').map(l => l.trim()).filter(Boolean);

interface Listing { readonly tips: ReadonlySet<string>; readonly tipRefs: ReadonlyMap<string, readonly string[]>; readonly main: string | null }

const savedWhereByAsker = new WeakMap<AskOrigin, Map<string, string>>();

/** Where `ask` last confirmed `sha` in `tree` remains saved on origin, or null when unconfirmed. */
export function originSavedAt(ask: AskOrigin, tree: string, sha: string): string | null {
  return savedWhereByAsker.get(ask)?.get(`${tree}\0${sha}`) ?? null;
}

/** One asker per pass: origin is listed once per address. A commit is saved when it is the tip of a branch or pull request there, is part
 *  of the main origin names now, or lies under a branch whose saved copy is still what origin holds. No answer = `unasked`: never removed. */
export function originAsker(deps: Pick<HandWtAgeDeps, 'git'>, timeoutMs: number): AskOrigin {
  const seen = new Map<string, Listing | null>();
  const whereMap = new Map<string, string>();
  const listing = (tree: string): Listing | null => {
    const url = deps.git(['remote', 'get-url', 'origin'], tree);
    const address = url.stdout.trim();
    if (url.status !== 0 || !address) return null;
    let key = address;
    if (!/^[^/]+:/u.test(address)) {   // a path (no scheme, no host): «../origin.git» names a different repository in every folder
      const top = deps.git(['rev-parse', '--show-toplevel'], tree);
      if (top.status !== 0 || !top.stdout.trim()) return null;
      key = resolve(top.stdout.trim(), address);
    }
    if (!seen.has(key)) {
      const r = deps.git(['ls-remote', 'origin'], tree, timeoutMs);
      const rows = r.status === 0 ? lines(r.stdout).map(l => l.split(/\s+/)) : [];
      // A partial or malformed answer is not confirmation, even if one line happens to name our commit.
      const valid = rows.length > 0 && rows.every(row => row.length === 2
        && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(row[0]!)
        && (row[1] === 'HEAD' || /^refs\/[^\s]+$/u.test(row[1]!)));
      if (valid) {
        const tipRefs = new Map<string, string[]>();
        for (const [sha, ref] of rows) {
          const list = tipRefs.get(sha!) ?? [];
          list.push(ref!);
          tipRefs.set(sha!, list);
        }
        seen.set(key, { tips: new Set(rows.map(x => x[0]!)), tipRefs, main: rows.find(x => x[1] === 'refs/heads/main')?.[0] ?? null });
      } else {
        seen.set(key, null);
      }
    }
    return seen.get(key)!;
  };
  const unfetched = new Set<string>();   // a main that origin did not hand over is asked for once per pass, not once per folder
  /** origin's main, here to compare with: fetched by its own name when this repository does not hold it yet (no ref is written). */
  const holds = (tree: string, sha: string): boolean => {
    const has = () => deps.git(['cat-file', '-e', `${sha}^{commit}`], tree).status === 0;
    if (has()) return true;
    if (unfetched.has(sha)) return false;
    const came = deps.git(['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', 'refs/heads/main'], tree, timeoutMs).status === 0 && has();
    if (!came) unfetched.add(sha);
    return came;
  };
  const ask: AskOrigin = (tree, starts) => {
    if (!starts.length) return 'unasked';
    const at = listing(tree);
    if (!at) return 'unasked';
    let main: string | null | undefined;
    for (const sha of starts) {
      if (at.tips.has(sha)) {
        const refs = at.tipRefs.get(sha) ?? [];
        const ref = refs.find(r => r !== 'HEAD') ?? refs[0] ?? 'HEAD';
        whereMap.set(`${tree}\0${sha}`, `origin:${ref}`);
        continue;
      }
      if (main === undefined) { if (at.main && !holds(tree, at.main)) return 'unasked'; main = at.main; }
      if (main && deps.git(['merge-base', '--is-ancestor', sha, main], tree).status === 0) {
        whereMap.set(`${tree}\0${sha}`, 'origin:refs/heads/main');
        continue;
      }
      const over = deps.git(['for-each-ref', '--contains', sha, '--format=%(objectname) %(refname)', 'refs/remotes/origin'], tree);
      const match = over.status === 0 ? lines(over.stdout).map(l => l.split(/\s+/)).find(([obj]) => obj && at.tips.has(obj)) : undefined;
      if (!match) return 'only-here';
      const refName = match[1] ?? '';
      const short = refName.startsWith('refs/remotes/origin/') ? `refs/heads/${refName.slice('refs/remotes/origin/'.length)}` : refName || 'HEAD';
      whereMap.set(`${tree}\0${sha}`, `origin:${short}`);
    }
    return 'saved';
  };
  savedWhereByAsker.set(ask, whereMap);
  return ask;
}

/** What removing this checkout would lose: a linked tree loses its HEAD, a clone its branches, tags and stash too. [] = git could not tell. */
export function startsOf(tree: string, clone: boolean, deps: Pick<HandWtAgeDeps, 'git'>): string[] {
  const head = deps.git(['rev-parse', '--verify', 'HEAD'], tree);
  if (head.status !== 0) return [];
  if (!clone) return lines(head.stdout);
  const refs = deps.git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/tags', 'refs/stash'], tree);
  if (refs.status !== 0) return [];
  const rows = lines(refs.stdout).map(l => l.split(' '));
  const top = rows.find(x => x[1] === 'refs/stash')?.[0];
  let older: string[] = [];
  if (top) {   // older stashes live only in its log: a log that cannot be read, or does not name the top one, hides them
    const log = deps.git(['reflog', 'show', '--format=%H', 'refs/stash', '--'], tree);
    older = log.status === 0 ? lines(log.stdout) : [];
    if (!older.includes(top)) return [];
  }
  return [...new Set([...lines(head.stdout), ...rows.map(x => x[0]!), ...older])];
}

/** Every repository a folder holds, at any depth (a bare one too). null = a folder could not be read. */
export function checkoutsIn(root: string, skip: readonly string[]): string[] | null {
  const found: string[] = [];
  const walk = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true });
    const names = new Set(entries.map(e => e.name));
    if (names.has('.git') || (names.has('HEAD') && names.has('objects') && names.has('refs'))) found.push(dir);
    if (names.has('HEAD') && names.has('objects')) return;
    for (const e of entries) if (e.isDirectory() && !skip.includes(e.name)) walk(join(dir, e.name));
  };
  try { walk(root); return found; } catch { return null; }
}
