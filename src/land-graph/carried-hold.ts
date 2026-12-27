// CARRIED-HOLD — S: a landing hold stops one pull request. C (12-25): #56601 was built on top of #56024, which DIRECTOR held; #56601 had no hold,
// landed, and took every line of #56024 along. Q: does this pull request bring the commits of a held one? A: ask git, only about the held pull
// requests that change a file this one changes, and once per held head: after that a landing costs one git call.
// Not seen here: held work that was copied by hand into a new commit.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lastOpenPrSnapshotFile, snapshotPath, type SnapshotTarget } from '../kit/gh-governor/open-pr-snapshot.js';
import { holdVerdict, readHolds } from './land-graph.js';

export interface HeldPr { readonly pr: number; readonly head: string; readonly reason: string; /** null = the list does not name them all: it is always asked about */ readonly files: readonly string[] | null }
export type CarryGit = (args: readonly string[]) => { readonly status: number | null; readonly stdout: string };

/** The commits a held head brings, by head. They never change, so each head is asked once. */
export interface HeldCommits { get(head: string): readonly string[] | undefined; put(head: string, commits: readonly string[]): void }

/** The open and landed pull requests that hold a commit · null = no answer. */
export type PullsWith = (commit: string) => readonly number[] | null;

/** null = nothing held comes along · a text = why it must wait. A git that does not answer is such a reason too: nothing lands unread. */
export function carriedHold(git: CarryGit, main: string, pr: number, head: string, files: readonly string[], held: readonly HeldPr[], known: HeldCommits, pullsWith: PullsWith): string | null {
  const mine = new Set(files), near = held.filter(h => h.pr !== pr && (!h.files || h.files.some(f => mine.has(f))));
  if (!near.length) return null;
  // A snapshot can omit an actively held PR. Resolve its current remote head, never a potentially stale local ref: all of them in one call (296 calls took
  // 355 s on 12-26 and no landing got an answer).
  const unlisted = near.filter(h => !h.head);
  if (unlisted.length) {
    const r = git(['ls-remote', '--exit-code', 'origin', ...unlisted.map(h => `refs/pull/${h.pr}/head`)]);
    const heads = new Map((r.status === 0 ? r.stdout.split('\n') : []).map(line => { const [oid = '', ref = ''] = line.trim().split(/\s+/); return [ref, oid] as const; }));
    for (let i = 0; i < near.length; i++) {
      const h = near[i]!;
      if (h.head) continue;
      const oid = heads.get(`refs/pull/${h.pr}/head`) ?? '';
      if (!/^[0-9a-f]{40,64}$/i.test(oid)) return `cannot tell whether it carries #${h.pr}, which is held`;
      near[i] = { ...h, head: oid };
    }
  }
  const same = near.find(h => h.head === head);
  if (same) return said(same);
  const own = (of: string): string[] | null => {
    const r = git(['rev-list', '--no-merges', of, '--not', main]);
    return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
  };
  let fetched: boolean | undefined; // the held heads that are not here come in one call, too
  const fetchHeld = () => fetched ??= git(['fetch', '-q', '--no-tags', 'origin', ...near.filter(h => !known.get(h.head)).map(h => `refs/pull/${h.pr}/head`)]).status === 0;
  const read = (h: HeldPr): readonly string[] | null => {
    const had = known.get(h.head);
    if (had) return had;
    const now = own(h.head) ?? (fetchHeld() ? own(h.head) : null);
    if (now) known.put(h.head, now);
    return now;
  };
  const commits = own(head);
  if (!commits) return 'its commits cannot be read, so nobody can tell whether it carries a held pull request';
  const ours = new Set(commits), sharing: HeldPr[] = [];
  for (const h of near) {
    const theirs = read(h);
    if (!theirs) return `cannot tell whether it carries #${h.pr}, which is held`;
    if (theirs.some(c => ours.has(c))) sharing.push(h);
  }
  if (!sharing.length) return null;
  // A main that is older than the one both were built on would make its commits look shared: read it once more before anything is refused.
  git(['fetch', '-q', 'origin', 'main']);
  for (const h of sharing) {
    const r = git(['merge-base', '--all', head, h.head]);
    const shared = r.status === 0 ? r.stdout.split('\n').filter(base => base && git(['merge-base', '--is-ancestor', base, main]).status !== 0) : [];
    // The held one may as well stand on top of this one: then the shared commit is this one's own head, or this one is the older of the two.
    for (const base of shared) {
      if (base === h.head) return said(h);
      if (base === head || pr < h.pr) continue;
      // Both may stand side by side on a third one: a commit that an older pull request without a hold holds too is that one's, not the held one's.
      // A younger one does not count: it may be one more that brings the held work along.
      const holders = pullsWith(base);
      if (!holders) return `cannot tell whether the commit it shares with #${h.pr}, which is held, is that one's own`;
      if (!holders.some(n => n < h.pr && !held.some(x => x.pr === n))) return said(h);
    }
  }
  return null;
}
const said = (h: HeldPr): string => `it carries the commits of #${h.pr}, which is held: ${h.reason}`.slice(0, 200);

let read: { key: string; held: HeldPr[] } | null = null;
/** The open pull requests under a hold that still holds. The list is read again only when its file or the holds change. A landing drops the list until
 *  the next refresh, so its last copy counts, however old; a place that never had a list compares nothing. */
export function heldOpenPrs(stateRoot: string, target: SnapshotTarget, holds = readHolds(stateRoot)): HeldPr[] {
  const at = (path: string): number => { try { return statSync(path).mtimeMs; } catch { return 0; } };
  const path = snapshotPath(stateRoot, target), stamp = `${at(path)}/${at(`${path}.dropped`)}`;
  const live = Object.entries(holds).filter(([, h]) => holdVerdict(h).block);
  const key = `${stateRoot} ${stamp} ${live.map(([pr, h]) => `${pr}:${h.at}`).join()}`;
  if (read?.key === key) return read.held;
  const open = new Map((lastOpenPrSnapshotFile(stateRoot, target, Infinity)?.prs ?? []).map(p => [String(p.number), p]));
  const held = live.flatMap(([pr, h]) => {
    const p = open.get(pr) as { headRefOid?: string; changedFiles?: number; files?: readonly { path: string }[] } | undefined;
    const files = (p?.files ?? []).map(f => f.path);
    return [{ pr: Number(pr), head: p?.headRefOid ?? '', reason: h.reason, files: files.length && files.length >= (p?.changedFiles ?? 0) ? files : null }];
  });
  read = { key, held };
  return held;
}

export type PrState = 'OPEN' | 'CLOSED' | 'MERGED';
/** The state of these pull requests, in one question · a number that is missing = not known · null = no answer. */
export type StatesOf = (prs: readonly number[]) => ReadonlyMap<number, PrState> | null;
export const endedHoldsFile = (stateRoot: string): string => join(stateRoot, 'land-graph', 'ended-holds.json');
const TOLD_FOR_MS = 10 * 60_000, UNTOLD_FOR_MS = 60_000; // not-policy: a closed pull request can be opened again, so its state is not older than this until the open list names it

/** ENDED-HOLDS-COST-NOTHING: the held ones without those that are merged or closed. The open list names an open one; only about the others is anybody asked,
 *  once for all of them, and the answer is kept: «merged» for good, the rest for ten minutes, no answer for one. One that is not known to have ended stays and
 *  is compared. The hold itself is not touched: a closed pull request that is opened again is still held. */
export function withoutEnded(stateRoot: string, held: readonly HeldPr[], statesOf: StatesOf, now = Date.now()): HeldPr[] {
  const unlisted = held.filter(h => !h.head).map(h => h.pr);
  if (!unlisted.length) return [...held];
  type Row = { readonly state: PrState | 'unknown'; readonly until: number };
  const path = endedHoldsFile(stateRoot);
  let saved: Record<string, Row | undefined> = {};
  try { saved = JSON.parse(readFileSync(path, 'utf8')) as typeof saved ?? {}; } catch { /* none yet, or torn: they are asked about again */ }
  const good = (pr: number): boolean => { const r = saved[pr]; return r?.state === 'MERGED' || (!!r && r.until > now && r.until <= now + TOLD_FOR_MS); };
  if (!unlisted.every(good)) {
    const said = statesOf(unlisted.filter(pr => saved[pr]?.state !== 'MERGED'));
    saved = Object.fromEntries(unlisted.map((pr): [string, Row] => {
      const state = said?.get(pr);
      return [String(pr), state ? { state, until: now + TOLD_FOR_MS } : good(pr) ? saved[pr]! : { state: 'unknown', until: now + UNTOLD_FOR_MS }];
    }));
    const tmp = `${path}.${process.pid}.tmp`;
    try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(tmp, JSON.stringify(saved)); renameSync(tmp, path); } catch { /* asked again next time */ }
  }
  return held.filter(h => h.head || !(good(h.pr) && (saved[h.pr]!.state === 'MERGED' || saved[h.pr]!.state === 'CLOSED')));
}

/** What `carriedHold` knows, on file. Only heads that are still held are kept; two writers at once lose an entry, and it is asked again. */
export function heldCommitsOnFile(stateRoot: string, held: readonly HeldPr[]): HeldCommits & { save(): void } {
  const path = join(stateRoot, 'land-graph', 'held-commits.json');
  let rows: Record<string, readonly string[]> = {}, added = false;
  const used = new Set(held.map(h => h.head)); // and the heads that were asked for: the open list does not name every held one
  try { rows = JSON.parse(readFileSync(path, 'utf8')) as typeof rows; } catch { /* none yet, or torn: every head is asked again */ }
  return {
    get: head => { used.add(head); return rows[head]; }, put: (head, commits) => { used.add(head); rows[head] = commits; added = true; },
    save: () => {
      if (!added) return;
      const tmp = `${path}.${process.pid}.tmp`;
      try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(tmp, JSON.stringify(Object.fromEntries(Object.entries(rows).filter(([head]) => used.has(head))))); renameSync(tmp, path); } catch { /* asked again next time */ }
    },
  };
}
