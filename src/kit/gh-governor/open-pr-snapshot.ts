// GH-BUDGET-GOVERNOR ① — one shared open-PR snapshot per repo (<stateRoot>/gh-governor/open-prs-<repo>.json).
// Every reader (the land graph's listPrs · `eln work next` · the steward space · every seat's idle work-pull knock) reads the
// file while it is younger than open_pr_snapshot.ttl_sec; exactly one process refreshes it (lock file), the others wait for the
// refresher's file. Measured before (20:0x): 23 seat processes each paging the whole list with body ⊕ files(first:100) per PR.
//
// The refresh itself is trimmed (⑤): one `gh pr list` without files (gh pages by 100), then files only for heads the files
// cache has not seen (number@head is immutable), batched over GraphQL aliases. A GitHub failure fails the refresh (the last
// snapshot is served ≤ stale_max_sec); one PR whose head moved mid-refresh (or whose files are unreadable) is left out of this
// snapshot (meta `skipped`) and re-read next refresh — a PR is never listed with an unknown file set.
// During a cooldown / budget refusal no refresh is tried: stale snapshot or a GhGovernorRefusal (the land graph skips its tick).
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bring } from '../git-bring/index.js';
import { debug } from '../../debug/log.js';
import { readRemoteUrl } from '../../git-fs/origin-url.js';
import { GhGovernorRefusal, activeCooldown, governorHome, type GhGovernorPolicy } from './index.js';
import { memoizeGit } from '../hq-git-offload/index.js';

export interface OpenPrRecord {
  readonly number: number; readonly headRefOid: string; readonly headRefName?: string; readonly baseRefName?: string;
  readonly mergeable?: string; readonly mergeStateStatus?: string;
  readonly changedFiles?: number; readonly title?: string; readonly body?: string; readonly isDraft?: boolean; readonly state?: string;
  readonly createdAt?: string; readonly updatedAt?: string; readonly author?: { login?: string };
  readonly isCrossRepository?: boolean; readonly labels?: ReadonlyArray<{ name: string }>;
  readonly files: ReadonlyArray<{ path: string }>;
}

export interface SnapshotTarget { readonly slug: string | null; readonly cwd?: string }

export interface SnapshotRun {
  readonly ok: boolean; readonly exitCode: number; readonly stdout: Buffer | string; readonly stderr: Buffer | string;
  readonly refused?: 'cooldown' | 'budget';
}
export interface SnapshotDeps {
  /** Landing readers only: also read merge state, from the synced refs and, for heads that are not here, with one GraphQL call per refresh. */
  readonly mergeHints?: boolean;
  /** The checkout whose refs are synced before the merge answers are renewed (absent = whatever latest-refresh left). */
  readonly syncRepo?: string;
  /** The PRs of the landing line: their merge state is read first. */
  readonly markFirst?: () => ReadonlySet<number>;
  readonly stateRoot: string;
  readonly now: () => number;
  readonly policy: GhGovernorPolicy;
  /** The governed gh door (production: runGhCliWithResult) — cwd / env carry the repo. */
  readonly run: (args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }) => SnapshotRun;
  readonly sleep: (ms: number) => void;
  readonly pid?: number;
  readonly alive?: (pid: number) => boolean;
  /** Per-call timeout of one gh child (ms). */
  readonly timeoutMs?: number;
  /** Optional total budget across lock waiting and all refresh calls. */
  readonly totalTimeoutMs?: number;
  /** A reader whose budget is shorter than a refresh: a complete copy within stale_max_sec is the answer, without lock or wait. */
  readonly serveStale?: boolean;
  /** REFILL-DOES-NOT-WAIT (12-24: a refresh of 882 pull requests took 38 s, a reader waited 20 s for it and then took the old copy anyway). A copy
   *  up to this old, also one that a landing dropped, is the answer at once. An older one is refreshed, or taken as it is while somebody else does that. */
  readonly copyMaxAgeSec?: number;
  /** The local repository whose synced refs answer merge state when GitHub refuses it (HEAD-MOVE-LOCAL-MERGE-HINTS). */
  readonly localRepo?: string;
  /** Local git runner for the files shortcut (default spawnSync git). */
  readonly git?: LocalGitRunner;
}

/** A PR left out of one snapshot: its head moved between the list and the files read, or its files were unreadable. */
export interface SkippedPr { readonly number: number; readonly head: string; readonly why: 'head-moved' | 'files-unreadable' | 'invalid-head' }
export interface SnapshotRead {
  readonly prs: OpenPrRecord[]; readonly fetchedAt: number; readonly source: 'cache' | 'fresh' | 'stale';
  /** PRs this snapshot left out (re-read on the next refresh) · absent = none. */
  readonly skipped?: readonly SkippedPr[];
}

/**
 * The fields the list asks for — no `files` (heavy: files(first:100) per PR) — every reader's needs, nothing else.
 * No merge state here (LAND-TICK-COMPLETES): GitHub computes it per PR, so a 100-PR page ran past its 10 s wall (HTTP 502) and one
 * lost page failed the whole list; with no snapshot every landing reader stopped (12-22 04:17–11:1x KST, 655 open PRs).
 */
export const LIST_FIELDS = 'number,changedFiles,headRefOid,headRefName,baseRefName,isDraft,state,title,author,isCrossRepository,createdAt,updatedAt,body,labels';

const slugIn = (url: string | null | undefined): string | null => /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec((url ?? '').trim())?.[1] ?? null;
const slugOfCwd = new Map<string, string | null>();
/**
 * OPEN-PR-ONE-COPY: the repository a target means, so every reader of one repository shares one file. A target without a slug used the
 * key «cwd», a second copy that nobody else refreshed: the nexus daemon runs in `/` and graph recipes in the installed package, where
 * `gh pr list` can only fail (12-22: that copy was 10 h old while the repository's own was 1 min old). Order: the slug · GH_REPO (gh's
 * own rule) · the checkout's origin · outside any checkout, the repository of this code. null = a checkout that is not on GitHub.
 */
export function snapshotSlug(t: SnapshotTarget): string | null {
  const given = t.slug || process.env.GH_REPO?.trim();
  if (given) return given;
  const cwd = t.cwd ?? process.cwd();
  const known = slugOfCwd.get(cwd);
  if (known !== undefined) return known;
  let slug = existsSync(cwd) ? slugIn(readRemoteUrl(cwd)) : null;
  if (!slug) {
    let dir = cwd;
    while (!existsSync(join(dir, '.git')) && dirname(dir) !== dir) dir = dirname(dir);
    if (!existsSync(join(dir, '.git'))) try {
      const { repository } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { repository?: string | { url?: string } };
      slug = slugIn(typeof repository === 'string' ? repository : repository?.url);
    } catch { /* no package file: gh's own resolution */ }
  }
  slugOfCwd.set(cwd, slug);
  return slug;
}
const repoKey = (t: SnapshotTarget): string => (snapshotSlug(t) ?? 'cwd').replace(/[^A-Za-z0-9._-]/g, '_');
export const snapshotPath = (stateRoot: string, t: SnapshotTarget): string => join(governorHome(stateRoot), `open-prs-${repoKey(t)}.json`);
const lockPath = (stateRoot: string, t: SnapshotTarget): string => `${snapshotPath(stateRoot, t)}.lock`;
const failedPath = (stateRoot: string, t: SnapshotTarget): string => `${snapshotPath(stateRoot, t)}.failed`;
function lastFailure(stateRoot: string, t: SnapshotTarget): { readonly at: number; readonly why: string } | null {
  try { return JSON.parse(readFileSync(failedPath(stateRoot, t), 'utf8')) as { at: number; why: string }; } catch { return null; }
}
const filesCachePath = (stateRoot: string, t: SnapshotTarget): string => join(governorHome(stateRoot), `pr-files-${repoKey(t)}.json`);

interface SnapshotFile { readonly v: 1; readonly slug: string | null; readonly fetchedAt: number; /** when GitHub was asked; the file is written minutes later */ readonly askedAt?: number; readonly prs: OpenPrRecord[]; readonly by?: number; readonly skipped?: SkippedPr[] }

const droppedPath = (stateRoot: string, t: SnapshotTarget): string => `${snapshotPath(stateRoot, t)}.dropped`;
function readSnapshotFile(stateRoot: string, t: SnapshotTarget, path = snapshotPath(stateRoot, t)): SnapshotFile | null {
  try {
    const f = JSON.parse(readFileSync(path, 'utf8')) as SnapshotFile;
    return f && f.v === 1 && typeof f.fetchedAt === 'number' && Array.isArray(f.prs) ? f : null;
  } catch { return null; }
}

/** Which file is there now: a refresh renames a new one into place. */
function snapshotMark(stateRoot: string, t: SnapshotTarget): string { return fileMark(snapshotPath(stateRoot, t)); }
function fileMark(path: string): string { try { const s = statSync(path); return `${s.ino}:${s.mtimeMs}:${s.size}`; } catch { return 'absent'; } }

function writeAtomic(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

const defaultAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** One-holder lock file (`<pid> <at>`): a dead or older-than-staleMs holder is broken. null = another live holder has it. */
function tryLockFile(p: string, o: { readonly nowMs: number; readonly staleMs: number; readonly pid: number; readonly alive: (pid: number) => boolean }): (() => void) | null {
  mkdirSync(join(p, '..'), { recursive: true });
  try {
    if (existsSync(p)) {
      let holder = NaN;
      try { holder = Number(readFileSync(p, 'utf8').trim().split(' ')[0]); } catch { /* torn */ }
      const old = o.nowMs - statSync(p).mtimeMs > o.staleMs;
      if (old || !Number.isInteger(holder) || !o.alive(holder)) rmSync(p, { force: true });
    }
    const fd = openSync(p, 'wx'); writeFileSync(fd, `${o.pid} ${o.nowMs}`); closeSync(fd);
    return () => { try { if (readFileSync(p, 'utf8').startsWith(`${o.pid} `)) rmSync(p, { force: true }); } catch { /* gone */ } };
  } catch { return null; }
}

function tryLock(d: SnapshotDeps, t: SnapshotTarget): (() => void) | null {
  return tryLockFile(lockPath(d.stateRoot, t), {
    nowMs: d.now(), staleMs: d.policy.snapshot.lockStaleSec * 1000, pid: d.pid ?? process.pid, alive: d.alive ?? defaultAlive,
  });
}

/**
 * SCALE-HEAD-GATE (12-06 · the review scale-out queue held 138 PR@head rows, 83 closed and 19 at an old head, 5.5 days old): the
 * open set and each PR's head from the shared snapshot file alone — no refresh, no GitHub call. A PR the snapshot skipped (head
 * moved mid-refresh) maps to null = open, head unknown. null = no snapshot or older than maxAgeMs (the caller must not judge).
 */
export function peekOpenPrHeads(stateRoot: string, t: SnapshotTarget, nowMs: number, maxAgeMs: number): Map<number, string | null> | null {
  const f = readSnapshotFile(stateRoot, t);
  if (!f || nowMs - f.fetchedAt > maxAgeMs) return null;
  const m = new Map<number, string | null>();
  for (const p of f.prs) if (Number.isInteger(p.number) && typeof p.headRefOid === 'string') m.set(p.number, p.headRefOid);
  for (const k of f.skipped ?? []) if (!m.has(k.number)) m.set(k.number, null);
  return m;
}

/** What somebody just did to one open PR: it left, or it has another head, base or draft state. `files` go with a head. */
export interface OpenPrChange { readonly pr: number; readonly left?: true; readonly head?: string; readonly files?: readonly string[]; readonly base?: string; readonly draft?: boolean }
export interface InvalidateOpenPrSnapshotOpts {
  /** When a single known PR left the open list (landed or closed), remove only that PR and keep the rest of the shared list. */
  readonly leftPr?: number;
  /** ONE-ROW-CHANGES: one known PR changed: only its row does. */
  readonly changed?: OpenPrChange;
}

type NotedChange = OpenPrChange & { readonly at: number; /** its head when it was written down */ readonly from?: string };
const changesPath = (stateRoot: string, t: SnapshotTarget): string => `${snapshotPath(stateRoot, t)}.changes`;
const CHANGES_KEPT_MS = 15 * 60_000; // not-policy: longer than any refresh takes (lock_stale_sec); a refresh drops nothing it was not told

function withChanges<T extends { readonly prs: readonly OpenPrRecord[]; readonly skipped?: readonly SkippedPr[] }>(list: T, changes: readonly NotedChange[]): T {
  if (!changes.length) return list;
  let prs = [...list.prs], skipped = list.skipped;
  for (const c of changes) {
    if (c.left) { prs = prs.filter(p => p.number !== c.pr); skipped = skipped?.filter(p => p.number !== c.pr); continue; }
    prs = prs.map(p => {
      if (p.number !== c.pr) return p;
      const baseChanged = c.base !== undefined && c.base !== p.baseRefName;
      const row = { ...p, ...(c.base === undefined ? {} : { baseRefName: c.base }), ...(c.draft === undefined ? {} : { isDraft: c.draft }) };
      // A head that is neither the one before the change nor the one after it is newer than both.
      if (c.head && p.headRefOid !== c.head && (c.from === undefined || p.headRefOid === c.from)) {
        const { mergeable: _m, mergeStateStatus: _s, changedFiles: _c, ...rest } = row;
        return { ...rest, headRefOid: c.head, files: (c.files ?? []).map(path => ({ path })), changedFiles: c.files?.length ?? 0 };
      }
      // Retargeting to another base invalidates mergeability computed against the previous base.
      if (baseChanged) {
        const { mergeable: _m, mergeStateStatus: _s, ...rest } = row;
        return rest;
      }
      return row;
    });
  }
  return { ...list, prs, ...(skipped === undefined ? {} : { skipped }) };
}
const readChanges = (stateRoot: string, t: SnapshotTarget): NotedChange[] => {
  try { const rows = JSON.parse(readFileSync(changesPath(stateRoot, t), 'utf8')) as NotedChange[]; return Array.isArray(rows) ? rows : []; } catch { return []; }
};

/** ONE-ROW-CHANGES (12-24 14:00 to 14:48: GitHub was asked for the whole list of 1,290 open PRs 149 times. A landing that met a refresh, one new head
 *  or one draft took the file away from all, and every reader waited or asked again). The row changes in the file, whoever refreshes, and the change is
 *  written down: a refresh that asked GitHub before it puts it into what it writes. false = the file or its lock is not to be had. */
function changeOneRow(stateRoot: string, t: SnapshotTarget, change: OpenPrChange, nowMs: number): boolean {
  const lock = `${changesPath(stateRoot, t)}.lock`;
  let release: (() => void) | null = null;
  for (let i = 0; i < 40 && !(release = tryLockFile(lock, { nowMs, staleMs: 30_000, pid: process.pid, alive: defaultAlive })); i++) sleepSync(25); // not-policy: a change takes some 50 ms
  if (!release) return false;
  try {
    const path = snapshotPath(stateRoot, t), last = droppedPath(stateRoot, t);
    const from = (readSnapshotFile(stateRoot, t, path) ?? readSnapshotFile(stateRoot, t, last))?.prs.find(p => p.number === change.pr)?.headRefOid;
    const noted: NotedChange = { ...change, at: nowMs, ...(from ? { from } : {}) };
    writeAtomic(changesPath(stateRoot, t), JSON.stringify([...readChanges(stateRoot, t).filter(c => nowMs - c.at < CHANGES_KEPT_MS), noted]));
    let changed = false;
    for (const file of [last, path]) for (let i = 0; i < 3; i++) {
      const mark = fileMark(file), f = readSnapshotFile(stateRoot, t, file);
      if (!f) { if (file === path) changed = mark === 'absent'; break; }
      const next = JSON.stringify(withChanges(f, [noted]));
      if (fileMark(file) !== mark) continue; // a refresh put a new list there meanwhile: that one gets the change too
      writeAtomic(file, next); if (file === path) changed = true;
      break;
    }
    return changed;
  } finally { release(); }
}

/** One known PR left or changed: only its row does (ONE-ROW-CHANGES). Otherwise drop the snapshot (unknown PR or change: the next reader refreshes;
 *  the dropped list stays beside it for `lastOpenPrSnapshotFile`). */
export function invalidateOpenPrSnapshot(stateRoot: string, t: SnapshotTarget, opts?: InvalidateOpenPrSnapshotOpts, nowMs = Date.now()): void {
  const change = opts?.changed ?? (opts?.leftPr === undefined ? undefined : { pr: opts.leftPr, left: true as const });
  if (change && Number.isInteger(change.pr) && change.pr > 0 && (!change.head || change.files)) {
    try { if (changeOneRow(stateRoot, t, change, nowMs)) return; } catch { /* the whole list goes, as before */ }
  }
  try { renameSync(snapshotPath(stateRoot, t), droppedPath(stateRoot, t)); } catch { /* absent */ }
}

const text = (b: Buffer | string): string => (typeof b === 'string' ? b : b.toString('utf8'));

function refusalOf(r: SnapshotRun, what: string): GhGovernorRefusal | Error {
  if (r.refused) return new GhGovernorRefusal(r.refused, text(r.stderr).trim().split('\n')[0] ?? `${what} refused`);
  return new Error(`gh ${what} rc=${r.exitCode}: ${text(r.stderr).trim().slice(0, 160)}`);
}

/**
 * One refresh: list without files ⊕ files for unseen heads. A GitHub failure (list · a files request) throws (the last snapshot
 * is served). One PR whose head moved between the list and its files read, or whose files are unreadable, is LEFT OUT of this
 * snapshot (never listed with a guessed file set) and re-read on the next refresh — 11-28 22:1x: ~300 open PRs with the
 * smart-merge finisher pushing meant one head always moved, so «fail the whole refresh» never wrote a snapshot (land graph 70 min).
 */
function refresh(d: SnapshotDeps, t: SnapshotTarget): { prs: OpenPrRecord[]; skipped: SkippedPr[] } {
  const timeoutMs = d.timeoutMs ?? 60_000;
  const env = t.slug ? { ...process.env, GH_REPO: t.slug } : undefined;
  const opts = { ...(t.cwd ? { cwd: t.cwd } : {}), ...(env ? { env } : {}), timeoutMs };
  const listArgs = ['pr', 'list', '--state', 'open', '--limit', String(d.policy.snapshot.listLimit), '--json', LIST_FIELDS, ...(t.slug ? ['--repo', t.slug] : [])];
  const list = d.run(listArgs, opts);
  if (!list.ok) throw refusalOf(list, 'pr list');
  let raw = JSON.parse(text(list.stdout)) as Array<Record<string, unknown>>;
  if (!Array.isArray(raw)) throw new Error('gh pr list: not an array');
  if (raw.length >= d.policy.snapshot.listLimit) throw new Error(`gh pr list: ${raw.length} rows reach the limit, so the list may be cut`);

  let cache: Record<string, string[]> = {};
  try { cache = JSON.parse(readFileSync(filesCachePath(d.stateRoot, t), 'utf8')) as Record<string, string[]>; } catch { cache = {}; }
  const keyOf = (n: number, head: string) => `${n}@${head}`;
  const files = new Map<string, string[]>();
  const missing: Array<{ number: number; head: string; base?: string }> = [];
  // OPEN-PR-FILES-FROM-LOCAL-GIT: the repository the latest-refresh keeps in sync, for every reader. Only while that sync is fresh: a main
  // ref left behind by a failed fetch would give an old merge base.
  if (d.syncRepo) try { // the answers are of the main of now: the refs first, on their own clock
    refreshLocalGitLatestAtTickStart(t, { stateRoot: d.stateRoot, repo: d.syncRepo, now: d.now, policy: d.policy, prNumbers: raw.map(p => Number(p.number)), ...(d.git ? { git: d.git } : {}) });
  } catch { /* no sync: no answer is made or claimed for this main */ }
  const local = assessLocalGitLatest(d.stateRoot, t, d.policy, d.now());
  const longKeys = new Set<string>();
  const trusted = (base: string | undefined): boolean => local.ok && !retainedAfterTimeout(local.state) && (base === undefined || base === local.state.mainRef.replace(/^.*\//, ''));
  const longFiles = (n: number, head: string, base: string | undefined): string[] | null => {
    // A fetch that ran out of time keeps the old main ref and still reads as fresh for land readers. Here it is not good enough.
    if (!local.ok || !trusted(base)) return null;
    const answer = localPrFiles(d, local.state.repo, local.state.mainRef, head, opts);
    if (answer) longKeys.add(keyOf(n, head));
    return answer;
  };
  const skipped: SkippedPr[] = [];
  const tip = local.ok ? refTip(d, local.state.repo, local.state.mainRef, opts) : null, readAt = cache[LONG_READ_AT]?.[0];
  const same = local.ok && tip && readAt
    ? sameMergeBase(d, local.state.repo, readAt, tip, raw.map(p => String(p.headRefOid ?? '')).filter((h, i) => Array.isArray(cache[`long:${keyOf(Number(raw[i]!.number), h)}`])), opts) : new Set<string>();
  for (const p of raw) {
    const n = Number(p.number); const head = String(p.headRefOid ?? '');
    if (!Number.isInteger(n) || n <= 0) throw new Error('gh pr list: row without valid number');
    if (!/^[0-9a-f]{40}$/i.test(head)) { skipped.push({ number: n, head, why: 'invalid-head' }); continue; }
    // A list answer that already carries files (older gh shims · tests) is used as is.
    if (Array.isArray(p.files)) { files.set(keyOf(n, head), (p.files as Array<{ path?: unknown }>).map(f => String(f?.path ?? '')).filter(Boolean)); continue; }
    const base = typeof p.baseRefName === 'string' ? p.baseRefName : undefined;
    // A git answer is kept apart (`long:`) and asked again when main has moved its merge base (SAME-MERGE-BASE-SAME-FILES). When local git is failed,
    // stale, or cannot answer, do not serve or re-cache the outdated `long:` entry — fall back to GitHub instead. A plain list over 100
    // came from GitHub's file pages, so fresh local git replaces it while an unavailable local git keeps GitHub's cached list.
    const last = Array.isArray(cache[`long:${keyOf(n, head)}`]) ? cache[`long:${keyOf(n, head)}`] : undefined;
    const hit = last ?? cache[keyOf(n, head)];
    if (last && same.has(head) && trusted(base)) { longKeys.add(keyOf(n, head)); files.set(keyOf(n, head), last); continue; }
    if (!Array.isArray(hit) || last) {
      const localFiles = longFiles(n, head, base);
      if (localFiles !== null) files.set(keyOf(n, head), localFiles);
      else missing.push({ number: n, head, ...(base ? { base } : {}) });
      continue;
    }
    files.set(keyOf(n, head), (hit.length > 100 ? longFiles(n, head, base) : null) ?? hit);
  }
  for (let i = 0; i < missing.length; i += d.policy.snapshot.filesBatch) {
    const batch = missing.slice(i, i + d.policy.snapshot.filesBatch);
    const fields = batch.map(m => `p${m.number}: pullRequest(number: ${m.number}) { headRefOid changedFiles files(first: 100) { nodes { path } pageInfo { hasNextPage } } }`).join(' ');
    const q = `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields} } }`;
    const r = d.run(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f', `query=${q}`], opts);
    if (r.refused) throw refusalOf(r, 'api graphql files');
    type Node = { headRefOid?: string; changedFiles?: number; files?: { nodes?: Array<{ path?: string }>; pageInfo?: { hasNextPage?: boolean } } } | null;
    let answer: { data?: { repository?: Record<string, Node> }; errors?: Array<{ path?: unknown }> };
    try { answer = JSON.parse(text(r.stdout)); } catch { throw refusalOf(r, 'api graphql files'); }
    const repo = answer?.data?.repository;
    const errors = answer?.errors;
    const affected = new Set<string>();
    if (errors !== undefined) {
      if (!Array.isArray(errors) || errors.length === 0) throw new Error('gh api graphql files: malformed errors');
      for (const error of errors) {
        const path = error?.path;
        if (!Array.isArray(path) || path[0] !== 'repository' || typeof path[1] !== 'string' || !batch.some(m => `p${m.number}` === path[1])) {
          throw new Error('gh api graphql files: unscoped GraphQL error');
        }
        affected.add(path[1]);
      }
    }
    if (!repo || (!r.ok && affected.size === 0)) throw refusalOf(r, 'api graphql files');
    for (const m of batch) {
      if (affected.has(`p${m.number}`)) { skipped.push({ number: m.number, head: m.head, why: 'files-unreadable' }); continue; }
      const node = repo?.[`p${m.number}`];
      const nodes = node?.files?.nodes;
      const sameHead = !!node && node.headRefOid === m.head;
      if (sameHead && node!.files?.pageInfo?.hasNextPage === false && Array.isArray(nodes)) {
        files.set(keyOf(m.number, m.head), nodes.map(f => String(f?.path ?? '')).filter(Boolean)); continue;
      }
      // OPEN-PR-MOVED-HEAD: pushed between the list and this read. The answer holds the new head and that head's files, so the row moves
      // to it. Leaving it out made the whole snapshot «incomplete», and every `eln work next` found nothing until the next one.
      const moved = String(node?.headRefOid ?? '');
      if (!sameHead && /^[0-9a-f]{40}$/i.test(moved) && node!.files?.pageInfo?.hasNextPage === false && Array.isArray(nodes)) {
        raw = raw.map(p => Number(p.number) === m.number ? { ...p, headRefOid: moved, changedFiles: node!.changedFiles ?? nodes.length } : p);
        files.set(keyOf(m.number, moved), nodes.map(f => String(f?.path ?? '')).filter(Boolean)); continue;
      }
      // > 100 files: the synced local ref answers first (OPEN-PR-SNAPSHOT-LOCAL-FILES-DIFF · API 0); REST pages only when the
      // local diff is unavailable. Unreadable, or pushed with > 100 files: that PR is left out of this snapshot
      // (no partial file set) and its files are read again on the next refresh (not cached).
      const paged = sameHead && node!.files?.pageInfo?.hasNextPage === true
        ? (longFiles(m.number, m.head, m.base) ?? restFiles(d, m.number, node!.changedFiles, opts))
        : null;
      if (!paged) { skipped.push({ number: m.number, head: m.head, why: node && !sameHead ? 'head-moved' : 'files-unreadable' }); continue; }
      files.set(keyOf(m.number, m.head), paged);
    }
  }
  // Keep only the open heads' entries (the cache never grows past the open set).
  writeAtomic(filesCachePath(d.stateRoot, t), JSON.stringify(Object.fromEntries([...files].map(([k, v]) => [longKeys.has(k) ? `long:${k}` : k, v] as [string, string[]]).concat(tip ? [[LONG_READ_AT, [tip]]] : []))));
  const listed = raw.filter(p => files.has(keyOf(Number(p.number), String(p.headRefOid)))).map(p => {
    const n = Number(p.number); const head = String(p.headRefOid);
    const rest: Record<string, unknown> = { ...p };
    delete rest.files;
    return { ...(rest as Omit<OpenPrRecord, 'files'>), number: n, headRefOid: head, files: files.get(keyOf(n, head))!.map(path => ({ path })) };
  });
  const synced = d.mergeHints && local.ok && successfulLocalGitSync(local.state) ? local.state : null;
  return { prs: d.mergeHints ? renewMarks(d, t, listed, synced, opts) : keptWords(d.stateRoot, t, listed, d.now(), synced?.mainSha ?? null), skipped };
}

/** MARKS-STAY (12-24: 0 of 1,432 open PRs said whether they clash with main. A landing reader marked fifty, and the next refresh, by anyone, wrote the list
 *  without them, so the queue that joins a moved PR with main went from 279 an hour to one in several hours.) A mark belongs to one head and is kept beside the
 *  list: every refresh puts it back. No mark = not known, never «clean». */
type Mark = Pick<OpenPrRecord, 'mergeable' | 'mergeStateStatus'> & {
  /** true until then */ readonly at: number; /** read or asked last */ readonly tried?: number;
  /** the main it was merged with here */ readonly main?: string; /** main has changed a file of the PR since: what it says is old */ readonly again?: true;
  /** a file of it is not here: not merged here again for an hour */ readonly away?: number };
/** What a mark says to readers. AGAIN-IS-UNKNOWN: main has changed a file of the PR since, so «clean» is not known until it is merged again; an old clash still is one. */
const said = (m: Mark | undefined): Partial<Mark> => (m?.again && m.mergeable !== 'CONFLICTING' ? {} : m ?? {});
const MARK_KEPT_MS = 6 * 3_600_000; // not-policy: a mark that nobody could confirm for this long says nothing
const MARK_WALL_MS = 20_000; // not-policy: DIRECTOR 12-24 20:16, what one refresh may spend on HQ; the rest is the next one's
const ONE_MERGE_MS = 3_000; // not-policy: measured 0.1 to 0.3 s; one whose file is not here takes git 57 s to say so (#55432, 12-24)
const AWAY_MS = 3_600_000; // not-policy: see Mark.away
const marksPath = (stateRoot: string, t: SnapshotTarget): string => `${snapshotPath(stateRoot, t)}.marks`;
function keptMarks(stateRoot: string, t: SnapshotTarget, prs: readonly OpenPrRecord[], now: number): Map<number, Mark> {
  let kept: Record<string, Mark> = {};
  try { kept = JSON.parse(readFileSync(marksPath(stateRoot, t), 'utf8')) as Record<string, Mark>; } catch { /* none yet, or torn: read again */ }
  return new Map(prs.flatMap(p => { const m = kept?.[`${p.number}@${p.headRefOid}`]; return m ? [[p.number, now - m.at < MARK_KEPT_MS ? m : { at: 0, tried: m.tried, away: m.away }] as const] : []; }));
}

const marked = (prs: readonly OpenPrRecord[], marks: ReadonlyMap<number, Mark>): OpenPrRecord[] => prs.map(p => { const { mergeable: _old, mergeStateStatus: _state, ...row } = p, { mergeable, mergeStateStatus } = said(marks.get(p.number));
  return { ...row, ...(mergeable ? { mergeable } : {}), ...(mergeStateStatus ? { mergeStateStatus } : {}) }; });

/**
 * What a reader of the list says about each head and `main`: the kept answers, and nobody tests a merge here (CLASH-LINE-SEES-THE-SHARED-LIST, DIRECTOR 12-26 10:48).
 * An answer is of one (head, main): «clean» at another main is not known. An old clash still is one, or each landing would empty the line; who acts on it asks again.
 */
export function keptWords(stateRoot: string, t: SnapshotTarget, prs: readonly OpenPrRecord[], now: number, main: string | null): OpenPrRecord[] {
  return sureAt(prs, keptMarks(stateRoot, t, prs, now), main);
}
const sureAt = (prs: readonly OpenPrRecord[], marks: ReadonlyMap<number, Mark>, main: string | null): OpenPrRecord[] =>
  marked(prs, new Map([...marks].map(([n, m]) => [n, m.main && m.main !== main ? { ...m, again: true as const } : m])));

/** The one writer of the marks, inside the refresh that holds the lock of the list: a head without a mark, a moved head and one whose files main changed are measured. */
function renewMarks(d: SnapshotDeps, t: SnapshotTarget, prs: readonly OpenPrRecord[], synced: LocalGitLatestState | null,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): OpenPrRecord[] {
  const marks = keptMarks(d.stateRoot, t, prs, d.now());
  readMarks(d, prs, marks, opts, synced);
  try { writeAtomic(marksPath(d.stateRoot, t), JSON.stringify(Object.fromEntries(prs.flatMap(p => { const m = marks.get(p.number); return m ? [[`${p.number}@${p.headRefOid}`, m]] : []; })))); }
  catch (e) { debug.log('gh-governor', 'merge-marks-not-kept', { why: String(e) }, { level: 'warn' }); }
  return sureAt(prs, marks, synced?.mainSha ?? null);
}

/**
 * Merge state is a hint for landing readers (SMART-MERGE-AUTO-ON-HEAD-MOVE); a failed read never fails the snapshot. LOCAL-ANSWERS-FIRST (12-24: GitHub said
 * UNKNOWN for 49 of 50 open PRs, because main moves before it has worked them out; the synced refs answered all 50 and 20 clash). A PR is merged with main here once
 * per head, and again only when main has since changed a file of it. In front: the landing line, then ready PRs, then who waited longest. GitHub is asked about
 * one batch of those whose head is not here.
 */
function readMarks(d: SnapshotDeps, prs: readonly OpenPrRecord[], marks: Map<number, Mark>, opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number },
  local: { readonly repo: string; readonly mainRef: string; readonly mainSha?: string | null; readonly prRefPrefix: string } | null): void {
  const until = Date.now() + MARK_WALL_MS, now = d.now(), main = local?.mainSha, git = d.git ?? defaultLocalGitRunner, main2files = new Map<string, Set<string> | null>();
  if (local && main) for (const p of prs) {
    const m = marks.get(p.number); if (!m?.main || m.again || !m.mergeable) continue;
    if (m.main !== main && !main2files.has(m.main)) {
      const left = until - Date.now(), r = left <= 0 ? null : git(local.repo, ['diff', '--name-only', '--no-renames', m.main, main], Math.min(opts.timeoutMs, left));
      main2files.set(m.main, r?.status === 0 ? new Set(r.stdout.split('\n')) : null);
    }
    const changed = m.main === main ? new Set<string>() : main2files.get(m.main);
    marks.set(p.number, !changed || p.files.some(f => changed.has(f.path)) ? { ...m, again: true } : { ...m, main, at: now }); // what main changed cannot be read: not known
  }
  const front = (() => { try { return d.markFirst?.() ?? new Set<number>(); } catch { return new Set<number>(); } })();
  const rank = (p: OpenPrRecord): number => (front.has(p.number) ? 0 : p.isDraft ? 2 : 1), asked = (p: OpenPrRecord): number => marks.get(p.number)?.tried ?? 0;
  const todo = prs.filter(p => { const m = marks.get(p.number); return !m?.mergeable || !m.main || m.again; }).sort((a, b) => rank(a) - rank(b) || asked(a) - asked(b) || b.number - a.number);
  const away = (p: OpenPrRecord): boolean => now - (marks.get(p.number)?.away ?? -AWAY_MS) < AWAY_MS, none: ReturnType<typeof localMarks> = { hints: new Map(), absent: [], unread: [] };
  const { hints, absent, unread } = local ? localMarks({ repo: local.repo, git }, todo.filter(p => !away(p)), main ?? local.mainRef, local.prRefPrefix, opts, until) : { ...none, absent: todo.map(p => p.number) };
  for (const n of unread) marks.set(n, { ...(marks.get(n) ?? { at: 0 }), away: now });
  for (const [n, hint] of hints) marks.set(n, { ...hint, at: now, tried: now, ...(main ? { main } : {}) });
  const elsewhere = new Set(absent), batch = todo.filter(p => elsewhere.has(p.number) || away(p)).slice(0, Date.now() < until ? d.policy.snapshot.mergeBatch : 0), answers = askGitHub(d, batch, { ...opts, timeoutMs: Math.min(opts.timeoutMs, until - Date.now()) });
  // No answer, or GitHub has not worked it out yet: what was known stays, and the others have their turn first.
  for (const { number: n } of batch) { const got = answers.get(n), { at, mergeable, mergeStateStatus, away: since, again, main: of } = marks.get(n) ?? { at: 0 }, gone = since === undefined ? {} : { away: since }; marks.set(n, got && got.mergeable !== 'UNKNOWN' ? { ...got, at: now, tried: now, ...gone } : { at, ...gone, ...(of ? { main: of } : {}), ...(again ? { again } : {}), ...(mergeable ? { mergeable } : {}), ...(mergeStateStatus ? { mergeStateStatus } : {}), tried: now }); }
}

/** One GraphQL call for one batch; only values read at the listed head. */
function askGitHub(d: SnapshotDeps, batch: readonly OpenPrRecord[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): Map<number, Pick<OpenPrRecord, 'mergeable' | 'mergeStateStatus'>> {
  const hints = new Map<number, Pick<OpenPrRecord, 'mergeable' | 'mergeStateStatus'>>();
  if (!batch.length) return hints;
  try {
    const q = `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${batch.map(p => `p${p.number}: pullRequest(number: ${p.number}) { headRefOid mergeable mergeStateStatus }`).join(' ')} } }`;
    const r = d.run(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f', `query=${q}`], { ...opts, timeoutMs: Math.min(opts.timeoutMs, d.policy.snapshot.mergeTimeoutSec * 1000) });
    if (!r.ok) throw refusalOf(r, 'api graphql merge state');
    const repo = (JSON.parse(text(r.stdout)) as { data?: { repository?: Record<string, { headRefOid?: string; mergeable?: string; mergeStateStatus?: string } | null> } }).data?.repository;
    for (const p of batch) {
      const got = repo?.[`p${p.number}`];
      if (got?.headRefOid === p.headRefOid) hints.set(p.number, { ...(got.mergeable ? { mergeable: got.mergeable } : {}), ...(got.mergeStateStatus ? { mergeStateStatus: got.mergeStateStatus } : {}) });
    }
  } catch (e) { if (e instanceof SnapshotDeadline) throw e; debug.log('gh-governor', 'merge-hints-unread', { batch: batch.length, why: e instanceof Error ? e.message : String(e) }, { level: 'warn' }); }
  return hints;
}

/** Merge state from the synced local refs (API 0): a merge-tree conflict against main = CONFLICTING, a clean tree = MERGEABLE. `absent` = the local head is not
 *  the listed head, `unread` = git gave no answer (a file of it is not here); what the time did not reach is in none of them. */
export function localMarks(d: { readonly repo: string; readonly git?: LocalGitRunner }, batch: readonly Pick<OpenPrRecord, 'number' | 'headRefOid'>[],
  main: string, prRefPrefix: string, opts: { timeoutMs: number }, until = Infinity) {
  const hints = new Map<number, Pick<OpenPrRecord, 'mergeable'>>(), absent: number[] = [], unread: number[] = [], started = Date.now();
  const git = d.git ?? defaultLocalGitRunner, prefix = prRefPrefix.replace(/\/+$/, '');
  if (!batch.length) return { hints, absent, unread };
  const one = batch.length === 1 ? `${prefix}/${batch[0]!.number}` : null;   // one ref is read from its file, without a process
  const refs = git(d.repo, one ? ['rev-parse', '--verify', one] : ['for-each-ref', '--format=%(objectname) %(refname)', prefix], opts.timeoutMs);
  const here = new Set(refs.status !== 0 ? [] : one ? [`${refs.stdout.trim()} ${one}`] : refs.stdout.split('\n'));
  for (const p of batch) {
    if (!here.has(`${p.headRefOid} ${prefix}/${p.number}`)) { absent.push(p.number); continue; }
    if (Date.now() > until) continue;
    const tree = git(d.repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', main, p.headRefOid], Math.min(opts.timeoutMs, ONE_MERGE_MS, Math.max(1, until - Date.now())));
    const [merged = '', clash = ''] = tree.stdout.trim().split('\n'), read = /^[0-9a-f]{40}$/i.test(merged) && (tree.status === 0 || tree.status === 1 && clash.trim() !== '');   // status 1 without a tree and a file is an error
    if (read) hints.set(p.number, { mergeable: tree.status ? 'CONFLICTING' : 'MERGEABLE' }); else unread.push(p.number);
  }
  debug.log('gh-governor', 'merge-hints-local', { batch: batch.length, hinted: hints.size, absent: absent.length, unread: unread.length, ms: Date.now() - started,
    conflicting: [...hints.values()].filter(h => h.mergeable === 'CONFLICTING').length });
  return { hints, absent, unread };
}

/** > 100 files: REST pages for that one PR. null = not known: the call failed, the answer cannot be read, a page is no list, an entry has no file name,
 *  or there are fewer names than the PR has files. Whoever reads this list decides by it whether a guarded file is among them, so a part of it is no answer. */
function restFiles(d: SnapshotDeps, n: number, count: number | undefined, opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): string[] | null {
  const r = d.run(['api', `repos/{owner}/{repo}/pulls/${n}/files?per_page=100`, '--paginate', '--slurp'], opts);
  if (!r.ok) return null;
  let pages: unknown;
  try { pages = JSON.parse(text(r.stdout)); } catch { return null; }
  if (!Array.isArray(pages) || !pages.every(page => Array.isArray(page))) return null;
  const names = (pages as unknown[][]).flat().map(file => (file as { filename?: unknown } | null)?.filename);
  if (!names.length || names.length < (count ?? 0) || !names.every((name): name is string => typeof name === 'string' && name !== '')) return null;
  return names;
}

/** What git says of a commit that is not in this repository, when it may not download it itself. */
const NOT_HERE = /lazy fetching disabled|bad object|bad revision|unknown revision|Invalid symmetric difference|unable to (?:read|find)|could not (?:fetch|parse)/iu;

/**
 * OPEN-PR-SNAPSHOT-LOCAL-FILES-DIFF: > 100 files answered from the local repository (`git diff --name-only <mainRef>...<rev>` — the
 * latest-refresh already synced every open head, API 0). null = the commit is not here / diff failed → the caller falls back to
 * REST pages. OPEN-PR-FILES-FROM-LOCAL-GIT (12-22): production named no repository, so 32 PRs were paged from GitHub — up to 30 calls
 * each per push — and got 3000 files where the change has 6, because GitHub diffed from an old merge base.
 */
function localPrFiles(d: SnapshotDeps, repo: string, mainRef: string, rev: string, opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): string[] | null {
  const git = d.git ?? defaultLocalGitRunner;
  const read = (): LocalGitRun => git(repo, ['diff', '--name-only', '--no-renames', `${mainRef}...${rev}`], opts.timeoutMs); // GATE-CODE-REVIEW-IN-ABSENCE: a rename lists its old path too
  let diff = read();
  // LAZY-FETCH-ONE-COMMIT: a head newer than the last sync is asked for once, by name, so git sends only what this repository lacks.
  if (diff.status !== 0 && NOT_HERE.test(diff.stderr) && git(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', 'origin', rev], opts.timeoutMs).status === 0) diff = read();
  if (diff.status !== 0) return null;
  return [...new Set(diff.stdout.split('\n').map(s => s.trim()).filter(Boolean))].sort();
}

/** The commit of main that every `long:` list of the files cache was read or confirmed against. */
const LONG_READ_AT = 'long-main';
const refTip = (d: SnapshotDeps, repo: string, ref: string, opts: { timeoutMs: number }): string | null => {
  const r = (d.git ?? defaultLocalGitRunner)(repo, ['rev-parse', '--verify', `${ref}^{commit}`], opts.timeoutMs), sha = r.stdout.trim();
  return r.status === 0 && /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
};
/**
 * SAME-MERGE-BASE-SAME-FILES (12-25: every refresh ran `git diff` for each of the 686 open PRs that git had answered before, 163 s, because main had moved,
 * and every reader of the list waited). A PR's files change with main only when main's new commits reach into the PR. Three git calls say for all PRs at once
 * where that is so. In the answer = its list stands; anything unread, and a main that was rewritten, is asked again.
 */
function sameMergeBase(d: SnapshotDeps, repo: string, from: string, to: string, heads: readonly string[], opts: { timeoutMs: number }): Set<string> {
  if (from === to || !heads.length) return new Set(heads);
  const git = d.git ?? defaultLocalGitRunner, none = new Set<string>();
  if (git(repo, ['merge-base', '--is-ancestor', from, to], opts.timeoutMs).status !== 0) return none;
  const added = git(repo, ['rev-list', `${from}..${to}`], opts.timeoutMs), walked = added.status === 0 ? git(repo, ['rev-list', '--parents', '--ignore-missing', ...heads, `^${from}`], opts.timeoutMs) : added;
  if (walked.status !== 0) return none;
  const main = new Set(added.stdout.split('\n').filter(Boolean)), parents = new Map(walked.stdout.split('\n').filter(Boolean).map(l => { const [sha, ...up] = l.split(' '); return [sha!, up] as const; }));
  const clear = new Set<string>();
  return new Set(heads.filter(head => {
    if (!parents.has(head)) return false; // not here, or already in the older main
    const seen = new Set<string>(), left = [head];
    for (let c = left.pop(); c; c = left.pop()) {
      if (main.has(c)) return false;
      if (seen.has(c) || clear.has(c)) continue;
      seen.add(c); left.push(...(parents.get(c) ?? []));
    }
    for (const c of seen) clear.add(c);
    return true;
  }));
}

const fromFile = (f: SnapshotFile, source: 'cache' | 'stale'): SnapshotRead =>
  ({ prs: f.prs, fetchedAt: f.fetchedAt, source, ...(f.skipped?.length ? { skipped: f.skipped } : {}) });

class SnapshotDeadline extends Error {}

/** The open PRs of the target repo: fresh file → it · else one refresher (lock) · else wait for the refresher · else stale. */
export function readOpenPrSnapshot(t: SnapshotTarget, d: SnapshotDeps): SnapshotRead {
  const deadline = d.totalTimeoutMs === undefined ? undefined : d.now() + Math.max(0, d.totalTimeoutMs);
  const git = d.git ?? defaultLocalGitRunner;
  const bounded: SnapshotDeps = deadline === undefined ? d : {
    ...d,
    git: (repo, args, ms) => {
      const remaining = deadline - d.now();
      if (remaining <= 0) throw new SnapshotDeadline('open PR snapshot: total timeout');
      const result = git(repo, args, Math.min(ms, remaining));
      if (d.now() >= deadline) throw new SnapshotDeadline('open PR snapshot: total timeout');
      return result;
    },
    run: (args, opts) => {
      const remaining = deadline - d.now();
      if (remaining <= 0) throw new SnapshotDeadline('open PR snapshot: total timeout');
      const result = d.run(args, { ...opts, timeoutMs: Math.min(opts.timeoutMs, remaining) });
      if (d.now() >= deadline) throw new SnapshotDeadline('open PR snapshot: total timeout');
      return result;
    },
  };
  return readSnapshotWithinDeadline({ ...t, slug: snapshotSlug(t) }, bounded, deadline);
}

function readSnapshotWithinDeadline(t: SnapshotTarget, d: SnapshotDeps, totalDeadline?: number): SnapshotRead {
  const s = d.policy.snapshot;
  const fresh = (f: SnapshotFile | null): boolean => !!f && d.now() - f.fetchedAt < s.ttlSec * 1000 && f.fetchedAt <= d.now() + 5_000;
  const staleOk = (f: SnapshotFile | null): boolean => !!f && d.now() - f.fetchedAt < s.staleMaxSec * 1000;
  const first = readSnapshotFile(d.stateRoot, t);
  if (fresh(first)) return fromFile(first!, 'cache');
  const copy = (sec: number): SnapshotFile | null => {
    const f = d.copyMaxAgeSec === undefined ? null : first ?? readSnapshotFile(d.stateRoot, t, droppedPath(d.stateRoot, t));
    return f && d.now() - f.fetchedAt < sec * 1000 ? f : null;
  };
  const near = copy(d.copyMaxAgeSec ?? 0);
  if (near) return fromFile(near, 'stale');
  if (d.serveStale && staleOk(first) && !first!.skipped?.length) return fromFile(first!, 'stale');
  const cool = activeCooldown(d, 'graphql');
  if (cool) {
    if (staleOk(first)) return fromFile(first!, 'stale');
    throw new GhGovernorRefusal('cooldown', `[gh-governor] open PR snapshot: GitHub cooldown until ${new Date(cool.until).toISOString()} and no snapshot younger than ${s.staleMaxSec}s`);
  }
  const failed = lastFailure(d.stateRoot, t);
  if (failed && d.now() >= failed.at && d.now() - failed.at < s.failedRetrySec * 1000) {
    if (staleOk(first)) return fromFile(first!, 'stale');
    throw new Error(`open PR snapshot: last refresh failed ${Math.round((d.now() - failed.at) / 1000)}s ago (next try after ${s.failedRetrySec}s) · ${failed.why}`);
  }
  const release = tryLock(d, t);
  if (release) {
    try {
      const again = readSnapshotFile(d.stateRoot, t); // another refresher may have finished between the read and the lock
      if (fresh(again)) return fromFile(again!, 'cache');
      let got: { prs: OpenPrRecord[]; skipped: SkippedPr[] };
      const askedAt = d.now();
      try { got = refresh(d, t); rmSync(failedPath(d.stateRoot, t), { force: true }); } catch (e) {
        if (e instanceof SnapshotDeadline) throw e;
        // One reader's own short time budget or seat budget says nothing about the next reader's.
        if (!(e instanceof GhGovernorRefusal) && !(e instanceof SnapshotDeadline)) writeAtomic(failedPath(d.stateRoot, t), JSON.stringify({ at: d.now(), why: e instanceof Error ? e.message : String(e) }));
        if (staleOk(again ?? first)) return fromFile((again ?? first)!, 'stale');
        throw e;
      }
      const fetchedAt = d.now();
      // ONE-ROW-CHANGES: the answer of GitHub is as old as the question. What was done to a PR after it is put in.
      const { prs, skipped = [] } = withChanges(got, readChanges(d.stateRoot, t).filter(c => c.at >= askedAt));
      if (skipped.length) {
        const preserved = [again, first, readSnapshotFile(d.stateRoot, t, droppedPath(d.stateRoot, t))]
          .find((candidate): candidate is SnapshotFile => !!candidate && !candidate.skipped?.length);
        if (preserved) return fromFile(preserved, 'stale');
      }
      writeAtomic(snapshotPath(d.stateRoot, t), JSON.stringify({ v: 1, slug: t.slug, fetchedAt, askedAt, prs, by: d.pid ?? process.pid, ...(skipped.length ? { skipped } : {}) } satisfies SnapshotFile));
      return { prs, fetchedAt, source: 'fresh', ...(skipped.length ? { skipped } : {}) };
    } finally { release(); }
  }
  const kept = copy(s.staleMaxSec);
  if (kept) return fromFile(kept, 'stale');
  // Lost the lock: wait for the refresher's file (never a second GitHub read).
  const deadline = Math.min(d.now() + s.waitForRefresherSec * 1000, totalDeadline ?? Infinity);
  // WORK-NEXT-LIGHT: the file is several MB — it is parsed again only when the refresher replaced it, not at every 250 ms look
  let f: SnapshotFile | null = null;
  let seen: string | null = null;
  for (;;) {
    const mark = snapshotMark(d.stateRoot, t);
    if (seen === null || mark !== seen) { f = readSnapshotFile(d.stateRoot, t); seen = mark; }
    if (fresh(f)) return fromFile(f!, 'cache');
    if (d.now() >= deadline || !existsSync(lockPath(d.stateRoot, t))) {
      if (staleOk(f)) return fromFile(f!, 'stale');
      // The refresher finished without a fresh file (its refresh failed) or the wait ran out: one more try as refresher.
      if (d.now() < deadline) return readSnapshotWithinDeadline(t, d, deadline);
      throw new Error(`open PR snapshot: refresher did not answer within ${s.waitForRefresherSec}s and no snapshot younger than ${s.staleMaxSec}s`);
    }
    d.sleep(Math.min(250, Math.max(0, deadline - d.now())));
  }
}

/** Blocking sleep for the sync readers (the snapshot wait is ≤ wait_for_refresher_sec). */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
}

// ── Local git single source of truth (LATEST-LOCAL-GIT-SOURCE) ───────────────────────────────────────────────────────
// latest-refresh fetches origin/main + open PR heads (+refs/pull/<N>/head:<prRefPrefix>/<N>) via git (0 GitHub API calls).
// Landing detection · PR head · changed files · file overlap are answered from local git refs + the shared open-PR snapshot.
// A batch timeout can retain the last successful heads within stale_max_sec. Failure and recovery are recorded durably.

export interface LocalGitRun { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly rawStderr?: string; readonly error?: Error; readonly signal?: string | null }
export type LocalGitRunner = (cwd: string, args: readonly string[], timeoutMs: number) => LocalGitRun;

// HQ-GIT-FETCH-OFFLOAD ②: pure SHA-keyed reads (diff A...B · merge-base · rev-list --count) ride the shared git-read cache.
export const defaultLocalGitRunner: LocalGitRunner = memoizeGit((cwd: string, args: readonly string[], timeoutMs?: number) => {
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024, // not-policy: git stdout buffer cap
    // LAZY-FETCH-ONE-COMMIT: HQ's repository is a partial clone. For a commit it lacks, git's own download names nothing that is already here and
    // brings the whole history: 82 MB and 32 CPU seconds a time (12-24). A list of names needs no file contents, so it reads what is here. A merge that lacks one is no answer.
    ...(args[0] === 'merge-tree' || args[0] === 'diff' && args.includes('--name-only') ? { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } } : {}),
  });
  return {
    status: r.error ? null : r.status,
    stdout: String(r.stdout ?? ''),
    stderr: `${r.stderr ?? ''}${r.error ? String(r.error) : ''}`,
    rawStderr: String(r.stderr ?? ''), error: r.error, signal: r.signal,
  };
}) as LocalGitRunner;

function localGitError(r: LocalGitRun): string {
  return (r.rawStderr ?? r.stderr).trim() ? r.stderr : r.error?.message || (r.signal ? `signal ${r.signal}` : `exit ${r.status}`);
}

export interface LocalGitFailureRecord {
  readonly at: number;
  readonly reason: string;
  readonly retainedHeads?: true;
}
export interface LocalGitRecoveryRecord { readonly at: number; readonly fromFailureAt: number; readonly previousReason: string }

export interface LocalGitLatestState {
  readonly v: 1;
  readonly slug: string | null;
  readonly repo: string;
  readonly mainRef: string;
  readonly mainSha: string | null;
  readonly prRefPrefix: string;
  /** PR number string → 40-hex commit SHA synced into `<prRefPrefix>/<N>`. */
  readonly prHeads: Readonly<Record<string, string>>;
  readonly lastOkAt: number | null;
  readonly lastTryAt: number | null;
  readonly lastError: string | null;
  readonly lastFailure: LocalGitFailureRecord | null;
  readonly lastRecovery: LocalGitRecoveryRecord | null;
  readonly refreshes: number;
  readonly failures: number;
}

export const localGitLatestPath = (stateRoot: string, t: SnapshotTarget): string =>
  join(governorHome(stateRoot), `local-git-latest-${repoKey(t)}.json`);

export const localPrRef = (pr: number, prefix = 'refs/remotes/origin/pr'): string =>
  `${prefix.replace(/\/+$/, '')}/${pr}`;

export type OpenPrSnapshotCopy = { readonly fetchedAt: number; readonly prs: readonly OpenPrRecord[] };

export function readOpenPrSnapshotFile(stateRoot: string, t: SnapshotTarget): { readonly fetchedAt: number; readonly askedAt?: number; readonly prs: readonly OpenPrRecord[]; readonly skipped?: readonly SkippedPr[] } | null {
  const f = readSnapshotFile(stateRoot, t);
  return f ? { fetchedAt: f.fetchedAt, ...(typeof f.askedAt === 'number' ? { askedAt: f.askedAt } : {}), prs: f.prs, ...(f.skipped?.length ? { skipped: f.skipped } : {}) } : null;
}

/** LANDING-KEEPS-OPEN-PR-LIST: the same, or the list a landing dropped until the next refresh, at most `maxAgeMs` old. For a reader that
 *  only asks «who works on this cell»: a pull request that just landed still counts there, and no list at all stops every cell
 *  (12-23 14:33: 1,190 cells of the fleet read as busy because a landing had just removed the file). */
export function lastOpenPrSnapshotFile(stateRoot: string, t: SnapshotTarget, maxAgeMs: number, nowMs = Date.now()): ReturnType<typeof readOpenPrSnapshotFile> {
  const now = readOpenPrSnapshotFile(stateRoot, t);
  if (now) return now;
  const f = readSnapshotFile(stateRoot, t, droppedPath(stateRoot, t)) ?? readSnapshotFile(stateRoot, t);   // a refresh may have finished meanwhile
  return f && nowMs - f.fetchedAt <= maxAgeMs ? { fetchedAt: f.fetchedAt, prs: f.prs, ...(f.skipped?.length ? { skipped: f.skipped } : {}) } : null;
}

export function readLocalGitLatestState(stateRoot: string, t: SnapshotTarget): LocalGitLatestState | null {
  try {
    const raw = JSON.parse(readFileSync(localGitLatestPath(stateRoot, t), 'utf8')) as Partial<LocalGitLatestState>;
    if (!raw || raw.v !== 1 || typeof raw.repo !== 'string' || typeof raw.mainRef !== 'string' || typeof raw.prRefPrefix !== 'string') return null;
    const prHeads: Record<string, string> = {};
    if (raw.prHeads && typeof raw.prHeads === 'object') {
      for (const [k, v] of Object.entries(raw.prHeads)) {
        if (/^\d+$/.test(k) && typeof v === 'string' && /^[0-9a-f]{40}$/i.test(v)) prHeads[k] = v;
      }
    }
    return {
      v: 1,
      slug: typeof raw.slug === 'string' ? raw.slug : null,
      repo: raw.repo,
      mainRef: raw.mainRef,
      mainSha: typeof raw.mainSha === 'string' && /^[0-9a-f]{40}$/i.test(raw.mainSha) ? raw.mainSha : null,
      prRefPrefix: raw.prRefPrefix,
      prHeads,
      lastOkAt: typeof raw.lastOkAt === 'number' ? raw.lastOkAt : null,
      lastTryAt: typeof raw.lastTryAt === 'number' ? raw.lastTryAt : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
      lastFailure: raw.lastFailure && typeof raw.lastFailure.at === 'number' && typeof raw.lastFailure.reason === 'string'
        ? {
          at: raw.lastFailure.at, reason: raw.lastFailure.reason,
          ...(raw.lastFailure.retainedHeads === true ? { retainedHeads: true } : {}),
        } : null,
      lastRecovery: raw.lastRecovery && typeof raw.lastRecovery.at === 'number' && typeof raw.lastRecovery.fromFailureAt === 'number' && typeof raw.lastRecovery.previousReason === 'string'
        ? { at: raw.lastRecovery.at, fromFailureAt: raw.lastRecovery.fromFailureAt, previousReason: raw.lastRecovery.previousReason } : null,
      refreshes: typeof raw.refreshes === 'number' ? raw.refreshes : 0,
      failures: typeof raw.failures === 'number' ? raw.failures : 0,
    };
  } catch { return null; }
}

export type LocalGitFreshness =
  | { readonly ok: true; readonly ageSec: number; readonly state: LocalGitLatestState }
  | { readonly ok: false; readonly status: 'absent' | 'failed' | 'stale'; readonly reason: string; readonly ageSec: number | null; readonly state: LocalGitLatestState | null };

/** stale_max_sec · plus retained_grace_sec while the latest refresh attempt was a batch timeout that kept the last good heads. */
export function staleLimitSec(state: LocalGitLatestState, policy: GhGovernorPolicy): number {
  const grace = policy.localGitLatest.retainedGraceSec ?? 0;
  return policy.localGitLatest.staleMaxSec + (grace > 0 && retainedAfterTimeout(state) ? grace : 0);
}

/** A successful or retained snapshot can be read until stale_max_sec (⊕ retained_grace_sec after a retained batch timeout). */
export function assessLocalGitLatest(stateRoot: string, t: SnapshotTarget, policy: GhGovernorPolicy, nowMs: number): LocalGitFreshness {
  const state = readLocalGitLatestState(stateRoot, t);
  if (!state) return { ok: false, status: 'absent', reason: 'local-git-latest absent — run latest-refresh', ageSec: null, state: null };
  const ageSec = state.lastOkAt !== null ? Math.round((nowMs - state.lastOkAt) / 1000) : null;
  if (state.lastError !== null) {
    return { ok: false, status: 'failed', reason: `local-git-latest fetch failed: ${state.lastError}`, ageSec, state };
  }
  if (state.lastOkAt === null || !state.mainSha) {
    return { ok: false, status: 'failed', reason: 'local-git-latest has no successful main ref', ageSec, state };
  }
  if (isFutureClock(state.lastOkAt, nowMs)) {
    return { ok: false, status: 'stale', reason: `local-git-latest clock skew (${state.lastOkAt} > ${nowMs})`, ageSec, state };
  }
  // LAND-LOCAL-GIT-REFRESH-TIMEOUT (12-13 KST: the batch fetch ran past its timeout on the loaded HQ, kept the last good heads, and
  // 600 s later every land-train read failed closed although only the fetch was slow): while the latest attempt is a retained
  // timeout, the heads stay readable for retained_grace_sec more. A reader that acts on a head re-fetches it (train verify).
  const limitSec = staleLimitSec(state, policy);
  if (nowMs - state.lastOkAt >= limitSec * 1000) {
    return { ok: false, status: 'stale', reason: `local-git-latest stale (${ageSec}s >= ${limitSec}s)`, ageSec, state };
  }
  return { ok: true, ageSec: ageSec ?? 0, state };
}

export interface LocalGitRefreshDeps {
  readonly stateRoot: string;
  readonly repo: string;
  readonly now: () => number;
  readonly policy: GhGovernorPolicy;
  readonly prNumbers: readonly number[];
  readonly git?: LocalGitRunner;
  readonly remote?: string;
  readonly mainBranch?: string;
  readonly force?: boolean;
  /** `prNumbers` is the whole open set (the tick's list): heads of PRs outside it are dropped. Otherwise (a single-PR
   *  re-read after a land · a reap prefetch) heads of PRs not named in this call are kept as they were. */
  readonly allOpen?: boolean;
  /** Refresher lock identity (tests): the pid written into the lock and the liveness probe for a holder. */
  readonly pid?: number;
  readonly alive?: (pid: number) => boolean;
}

export type LocalGitRefreshResult =
  | { readonly ok: true; readonly skipped?: 'fresh' | 'busy' | 'backoff'; readonly recovered: boolean; readonly missingPrs: readonly number[]; readonly state: LocalGitLatestState }
  | { readonly ok: false; readonly reason: string; readonly state: LocalGitLatestState };

const isSha = (s: string): boolean => /^[0-9a-f]{40}$/i.test(s);
// Source: 5s tolerance matches open-PR snapshot clock-skew guard on line 196.
const timeoutFallbackPrefix = 'batch PR fetch timed out; serving last good heads';
const retainedAfterTimeout = (state: LocalGitLatestState): boolean =>
  state.lastFailure?.retainedHeads === true && state.lastFailure.at === state.lastTryAt && state.lastTryAt !== state.lastOkAt;

/** Partial fetches may retain readable heads but do not establish a successful synchronization for merge assessment. */
export const successfulLocalGitSync = (s: LocalGitLatestState): boolean => !!s.mainSha && !(s.lastFailure && s.lastTryAt === s.lastFailure.at && (s.lastOkAt === null || s.lastTryAt >= s.lastOkAt));

const isFutureClock = (ts: number, nowMs: number): boolean => ts > nowMs + 5_000;

/**
 * LOCAL-GIT-LATEST-REFRESH-DEADLOCK ②: the land tick's start-of-tick refresh — the whole open set, on the policy cadence
 * (`refresh_interval_sec` · never forced, so a fresh state is a no-op), git fetch only (API 0). Without it a stale state stayed
 * stale: every prNow failed closed, nothing landed, and only a land refreshed it.
 */
export function refreshLocalGitLatestAtTickStart(t: SnapshotTarget, d: Omit<LocalGitRefreshDeps, 'force' | 'allOpen'>): LocalGitRefreshResult {
  return refreshLocalGitLatest(t, { ...d, allOpen: true });
}

/**
 * latest-refresh (API 0): fetches origin/main + every open PR head (`+refs/pull/<N>/head:<prRefPrefix>/<N>`) in one git fetch
 * on the configured cadence (`local_git_latest.refresh_interval_sec`). Records durable failure reasons and recovery transitions.
 */
export function refreshLocalGitLatest(t: SnapshotTarget, d: LocalGitRefreshDeps): LocalGitRefreshResult {
  const now = d.now();
  const git = d.git ?? defaultLocalGitRunner;
  const remote = d.remote ?? 'origin';
  const mainBranch = d.mainBranch ?? 'main';
  const mainRef = `refs/remotes/${remote}/${mainBranch}`;
  const prRefPrefix = d.policy.localGitLatest.prRefPrefix;
  const timeoutMs = d.policy.localGitLatest.fetchTimeoutSec * 1000;
  const uniqPrs = [...new Set(d.prNumbers.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const prev = readLocalGitLatestState(d.stateRoot, t);

  if (
    !d.force &&
    prev &&
    prev.lastError === null &&
    prev.lastOkAt !== null &&
    now - prev.lastOkAt >= 0 &&
    now - prev.lastOkAt < d.policy.localGitLatest.refreshIntervalSec * 1000 &&
    uniqPrs.every(n => typeof prev.prHeads[String(n)] === 'string')
  ) {
    return { ok: true, skipped: 'fresh', recovered: false, missingPrs: [], state: prev };
  }
  const notHeld = (s: LocalGitLatestState) => uniqPrs.filter(n => typeof s.prHeads[String(n)] !== 'string');
  // GIT-OCCAM ②: a batch that failed this interval (main fetched · heads kept) is retried once per refresh_interval_sec, not by
  // every reader: the state still answers within stale_max_sec.
  if (
    !d.force && prev && prev.lastError === null && prev.lastOkAt !== null && prev.lastTryAt !== null &&
    prev.lastFailure !== null && prev.lastFailure.at === prev.lastTryAt && prev.lastTryAt > prev.lastOkAt &&
    now - prev.lastTryAt >= 0 && now - prev.lastTryAt < d.policy.localGitLatest.refreshIntervalSec * 1000
  ) {
    return { ok: true, skipped: 'backoff', recovered: false, missingPrs: notHeld(prev), state: prev };
  }
  // GIT-OCCAM ① (대표 12-06 19:3x): one refresher at a time. Every land reader (graph status · train-manager · repair · triage)
  // refreshed at its own tick start; concurrent fetches into the same refs failed on «cannot lock ref», and each failure fell
  // into a serial per-PR fetch of the whole open set (320 fetches · 1 h+ per process). A busy refresher = read the last state.
  // Allow both the legacy three-fetch path and the timeout retry deadline before reclaiming a lock.
  const release = tryLockFile(`${localGitLatestPath(d.stateRoot, t)}.refresh.lock`, {
    nowMs: now, staleMs: Math.max(3 * timeoutMs, timeoutMs + d.policy.localGitLatest.retryTimeoutSec * 1000), pid: d.pid ?? process.pid, alive: d.alive ?? defaultAlive,
  });
  if (!release) {
    if (prev && prev.lastError === null && prev.lastOkAt !== null) return { ok: true, skipped: 'busy', recovered: false, missingPrs: notHeld(prev), state: prev };
    const reason = prev?.lastError ?? 'git refresh already in progress';
    const state: LocalGitLatestState = prev ?? { v: 1, slug: t.slug, repo: d.repo, mainRef, mainSha: null, prRefPrefix, prHeads: {}, lastOkAt: null, lastTryAt: null, lastError: reason, lastFailure: null, lastRecovery: null, refreshes: 0, failures: 0 };
    return { ok: false, reason, state };
  }
  try {
    return refreshLocalGitLatestLocked(t, d, { now, git, remote, mainBranch, mainRef, prRefPrefix, timeoutMs, uniqPrs, prev });
  } finally { release?.(); }
}

function refreshLocalGitLatestLocked(
  t: SnapshotTarget,
  d: LocalGitRefreshDeps,
  c: {
    readonly now: number; readonly git: LocalGitRunner; readonly remote: string; readonly mainBranch: string; readonly mainRef: string;
    readonly prRefPrefix: string; readonly timeoutMs: number; readonly uniqPrs: readonly number[]; readonly prev: LocalGitLatestState | null;
  },
): LocalGitRefreshResult {
  const { now, git, remote, mainBranch, mainRef, prRefPrefix, timeoutMs, uniqPrs, prev } = c;

  const mainSpec = `+refs/heads/${mainBranch}:${mainRef}`;
  const prSpecs = uniqPrs.map(n => `+refs/pull/${n}/head:${localPrRef(n, prRefPrefix)}`);
  const missingPrs: number[] = [];

  const recordFail = (reason: string): LocalGitRefreshResult => {
    const clean = reason.trim().slice(0, 240) || 'git fetch failed';
    const next: LocalGitLatestState = {
      v: 1,
      slug: t.slug,
      repo: d.repo,
      mainRef,
      mainSha: prev?.mainSha ?? null,
      prRefPrefix,
      prHeads: prev?.prHeads ?? {},
      lastOkAt: prev?.lastOkAt ?? null,
      lastTryAt: now,
      lastError: clean,
      lastFailure: { at: now, reason: clean },
      lastRecovery: prev?.lastRecovery ?? null,
      refreshes: prev?.refreshes ?? 0,
      failures: (prev?.failures ?? 0) + 1,
    };
    writeAtomic(localGitLatestPath(d.stateRoot, t), `${JSON.stringify(next)}\n`);
    return { ok: false, reason: clean, state: next };
  };

  // LOCAL-GIT-SKIP-MISSING-PR-REF (12-15 00:08–00:44 KST): one open PR whose `refs/pull/<N>/head` GitHub no longer serves (#46436 ·
  // a fleet-proposal draft whose head branch was deleted) made every batch fetch die «fatal: couldn't find remote ref
  // refs/pull/46436/head» — git aborts the WHOLE fetch on the first missing ref, the retry died the same way, the heads froze at
  // 00:08:37, and past the 1200 s wall every train read failed closed («pr unreadable» 24/24 queue lines · 0 lands · 36 min).
  // A PR ref the remote reports missing is dropped from this refresh (that PR alone is missing · one warning row) and the same
  // fetch re-runs for the rest inside the same timeout budget (no new number: the drop loop shares the fetch's own deadline).
  const gone = new Set<number>();
  const fetch = (specs: readonly string[], deadline: number, atomic = true): LocalGitRun => {
    let left = specs.filter(s => !gone.has(pullRefPr(s) ?? -1));
    for (;;) {
      if (left.length === 0) return { status: 0, stdout: '', stderr: '' };
      const remaining = deadline - d.now();
      if (remaining <= 0) return { status: null, stdout: '', stderr: 'PR fetch deadline elapsed' };
      const r = git(d.repo, ['fetch', ...(atomic ? ['--atomic'] : []), '--quiet', '--no-tags', remote, ...left], remaining);
      if (r.status === 0) return r;
      const missing = missingPullRefs(r.stderr).filter(n => left.some(s => pullRefPr(s) === n));
      if (missing.length === 0) return r;
      for (const n of missing) gone.add(n);
      debug.log('gh.governor', 'latest-refresh-missing-pr-ref', { slug: t.slug, prs: missing, reason: r.stderr.trim().slice(0, 240) }, { level: 'warn' });
      left = left.filter(s => !missing.includes(pullRefPr(s) ?? -1));
    }
  };
  const batchDeadline = d.now() + timeoutMs;
  // GIT-WALK-OF-OWN-COMMITS: what is absent comes by itself and the refs are set first; the fetch below then finds every name current and still judges the refs that are gone.
  if (!d.git) bring(d.repo, remote, [mainSpec, ...prSpecs], timeoutMs);
  const batch = fetch([mainSpec, ...prSpecs], batchDeadline);
  if (batch.status !== 0 && gone.size > 0 && d.now() >= batchDeadline) return recordFail(batch.stderr);
  if (batch.status !== 0 && prSpecs.length > 0 && /\bETIMEDOUT\b/.test(batch.stderr)) {
    const { retryBatchSize, retryTimeoutSec, staleMaxSec } = d.policy.localGitLatest;
    // This attempt retains the heads (a retained timeout), so it keeps them as long as readers may read them (staleLimitSec).
    const keepSec = staleMaxSec + (d.policy.localGitLatest.retainedGraceSec ?? 0);
    const size = Math.min(retryBatchSize, Math.ceil(prSpecs.length / 2));
    const deadline = d.now() + retryTimeoutSec * 1000;
    for (let offset = 0; offset < prSpecs.length; offset += size) {
      const remaining = deadline - d.now();
      const specs = prSpecs.slice(offset, offset + size);
      if (offset === 0) specs.unshift(mainSpec);
      const retry = remaining > 0 ? fetch(specs, deadline) : null;
      if (retry?.status === 0) continue;
      const detail = retry?.stderr.trim() || 'retry failed or deadline elapsed';
      // LAND-LOCAL-GIT-REFRESH-TIMEOUT (review r2): only a slow fetch keeps the heads. A retry that FAILED (DNS · auth · refused —
      // not ETIMEDOUT) is a real fetch failure: recorded as one, no retained heads, no grace — readers fail closed.
      if (retry && !/\bETIMEDOUT\b/.test(retry.stderr)) return recordFail(`batch PR fetch retry failed: ${detail}`);
      const reason = `${timeoutFallbackPrefix}: ETIMEDOUT; ${detail}`.slice(0, 240);
      const failedAt = d.now();
      const ageMs = prev?.lastOkAt == null ? Infinity : failedAt - prev.lastOkAt;
      if (!prev?.mainSha || prev.repo !== d.repo || prev.mainRef !== mainRef || prev.prRefPrefix !== prRefPrefix ||
          ageMs < 0 || ageMs >= keepSec * 1000) {
        return recordFail(`batch PR fetch ETIMEDOUT; ${detail}`);
      }
      const kept: LocalGitLatestState = {
        ...prev, lastTryAt: failedAt, lastError: null, lastFailure: { at: failedAt, reason, retainedHeads: true }, failures: prev.failures + 1,
      };
      writeAtomic(localGitLatestPath(d.stateRoot, t), `${JSON.stringify(kept)}\n`);
      debug.log('gh.governor', 'latest-refresh-timeout', { slug: t.slug, ageMs, reason }, { level: 'warn' });
      return { ok: true, recovered: false, missingPrs: uniqPrs.filter(n => !kept.prHeads[String(n)]), state: kept };
    }
  } else if (batch.status !== 0) {
    if (uniqPrs.length === 0) return recordFail(batch.stderr || `git fetch rc=${batch.status ?? 'err'}`);
    // Isolate whether origin/main itself failed (network/remote fault) vs a PR-ref fault.
    const mainOnly = git(d.repo, ['fetch', '--quiet', '--no-tags', remote, mainSpec], timeoutMs);
    if (mainOnly.status !== 0) return recordFail(mainOnly.stderr || batch.stderr || `git fetch main rc=${mainOnly.status ?? 'err'}`);
    // GIT-OCCAM ②: one batch retry (a ref-lock race clears), never a per-PR fetch of the whole open set. Still failing →
    // origin/main is fresh, the PR heads stay as the last good refresh left them (lastOkAt not advanced: readers judge them by
    // stale_max_sec), the reason is recorded, and a reader that needs one PR not held fetches that one PR itself.
    const retry = fetch([mainSpec, ...prSpecs], d.now() + timeoutMs, false);
    if (retry.status !== 0) {
      const rev = git(d.repo, ['rev-parse', '--verify', mainRef], timeoutMs);
      const sha = rev.status === 0 ? rev.stdout.trim() : '';
      if (!isSha(sha)) return recordFail(`rev-parse ${mainRef} failed: ${localGitError(rev)}`);
      if (!prev || prev.lastOkAt === null) return recordFail(retry.stderr || batch.stderr || `git fetch prs rc=${retry.status ?? 'err'}`);
      const reason = `batch PR fetch failed twice (heads kept from ${new Date(prev.lastOkAt).toISOString()}): ${(retry.stderr || batch.stderr).trim()}`.slice(0, 240);
      const kept: LocalGitLatestState = {
        ...prev, mainSha: sha, lastTryAt: now, lastError: null, lastFailure: { at: now, reason }, failures: prev.failures + 1,
      };
      writeAtomic(localGitLatestPath(d.stateRoot, t), `${JSON.stringify(kept)}\n`);
      return { ok: true, recovered: false, missingPrs: uniqPrs.filter(n => typeof kept.prHeads[String(n)] !== 'string'), state: kept };
    }
  }

  const mainRev = git(d.repo, ['rev-parse', '--verify', mainRef], timeoutMs);
  const mainSha = mainRev.status === 0 ? mainRev.stdout.trim() : '';
  if (!isSha(mainSha)) return recordFail(`rev-parse ${mainRef} failed: ${localGitError(mainRev)}`);

  // LOCAL-GIT-LATEST-REFRESH-DEADLOCK ①: a partial refresh (one PR after a land) must not wipe the other PRs' heads —
  // that turned every later re-read into «pr re-read failed». Only a call that names the whole open set prunes.
  const named = new Set(uniqPrs.map(String));
  const prHeads: Record<string, string> = {};
  if (!d.allOpen && prev) for (const [k, v] of Object.entries(prev.prHeads)) if (!named.has(k)) prHeads[k] = v;
  // GIT-PR-REFS-FOREACH: every head in ONE for-each-ref (was one rev-parse per open PR — ~600 git children per tick).
  const synced = readPrRefHeads(git, d.repo, prRefPrefix, timeoutMs);
  if (!synced) return recordFail('git for-each-ref failed while reading PR heads');
  for (const n of uniqPrs) {
    // LOCAL-GIT-SKIP-MISSING-PR-REF: a ref the remote no longer serves keeps its old local tip — never published as current.
    const sha = gone.has(n) ? undefined : synced.get(n);
    if (sha) prHeads[String(n)] = sha;
    else missingPrs.push(n);
    // r1 edge (밤 목자): a dropped PR's old local ref would still answer readLocalPrHead with its stale tip — remove it
    // (compare-and-swap on the tip read above · numeric PR refs only · a failed delete leaves the PR missing from prHeads anyway).
    const stale = gone.has(n) ? synced.get(n) : undefined;
    if (stale) git(d.repo, ['update-ref', '-d', localPrRef(n, prRefPrefix), stale], timeoutMs);
  }

  const recovered = prev !== null && prev.lastFailure !== null && (prev.lastError !== null || retainedAfterTimeout(prev));
  const lastRecovery: LocalGitRecoveryRecord | null = recovered
    ? { at: now, fromFailureAt: prev!.lastFailure!.at, previousReason: prev!.lastFailure!.reason }
    : prev?.lastRecovery ?? null;
  const next: LocalGitLatestState = {
    v: 1,
    slug: t.slug,
    repo: d.repo,
    mainRef,
    mainSha,
    prRefPrefix,
    prHeads,
    lastOkAt: now,
    lastTryAt: now,
    lastError: null,
    lastFailure: prev?.lastFailure ?? null,
    lastRecovery,
    refreshes: (prev?.refreshes ?? 0) + 1,
    failures: prev?.failures ?? 0,
  };
  writeAtomic(localGitLatestPath(d.stateRoot, t), `${JSON.stringify(next)}\n`);
  return { ok: true, recovered, missingPrs, state: next };
}

/** `+refs/pull/<N>/head:…` → N (any other refspec → null). */
function pullRefPr(spec: string): number | null {
  const m = /^\+?refs\/pull\/([1-9]\d*)\/head(?::|$)/.exec(spec);
  return m ? Number(m[1]) : null;
}

/** PR numbers git reported as «couldn't find remote ref refs/pull/<N>/head» (git stops at the first; the loop re-runs). */
export function missingPullRefs(stderr: string): number[] {
  return [...new Set([...stderr.matchAll(/^fatal: couldn't find remote ref refs\/pull\/([1-9]\d*)\/head\r?$/gm)].map(m => Number(m[1])))];
}

/** `<prRefPrefix>/<N>` → sha for every numeric PR ref, in one `git for-each-ref` (non-numeric/nested names ignored). */
function readPrRefHeads(git: LocalGitRunner, repo: string, prRefPrefix: string, timeoutMs: number): Map<number, string> | null {
  const base = `${prRefPrefix.replace(/\/+$/, '')}/`;
  const out = new Map<number, string>();
  const r = git(repo, ['for-each-ref', '--format=%(objectname) %(refname)', base], timeoutMs);
  if (r.status !== 0) return null;
  for (const line of r.stdout.split('\n')) {
    const [sha, ref] = line.trim().split(' ');
    if (!sha || !ref || !ref.startsWith(base) || !isSha(sha)) continue;
    const name = ref.slice(base.length);
    if (!/^[1-9]\d*$/.test(name)) continue;
    out.set(Number(name), sha);
  }
  return out;
}

export interface LocalGitQueryDeps {
  readonly stateRoot: string;
  readonly repo: string;
  readonly now: () => number;
  readonly policy: GhGovernorPolicy;
  readonly git?: LocalGitRunner;
  readonly remote?: string;
  /** Attempt one on-demand `git fetch` of `refs/pull/<pr>/head` when the local ref is missing (default true). */
  readonly onDemandFetch?: boolean;
}

export type LocalGitPrHeadResult =
  | { readonly ok: true; readonly pr: number; readonly head: string; readonly ref: string; readonly mainSha: string; readonly ageSec: number }
  | { readonly ok: false; readonly status: 'absent' | 'failed' | 'stale' | 'missing-ref'; readonly reason: string };

/** Local git PR head from `<prRefPrefix>/<N>` (0 GitHub API calls). Fails closed when state is absent/failed/stale. */
export function readLocalPrHead(t: SnapshotTarget, pr: number, d: LocalGitQueryDeps): LocalGitPrHeadResult {
  const fresh = assessLocalGitLatest(d.stateRoot, t, d.policy, d.now());
  if (!fresh.ok) return { ok: false, status: fresh.status, reason: fresh.reason };
  const git = d.git ?? defaultLocalGitRunner;
  const ref = localPrRef(pr, fresh.state.prRefPrefix);
  const timeoutMs = d.policy.localGitLatest.fetchTimeoutSec * 1000;
  const rev = git(d.repo, ['rev-parse', '--verify', ref], timeoutMs);
  const liveHead = rev.status === 0 ? rev.stdout.trim() : '';
  const head = retainedAfterTimeout(fresh.state) && isSha(liveHead) ? fresh.state.prHeads[String(pr)] ?? '' : liveHead;
  if (!isSha(head)) return { ok: false, status: 'missing-ref', reason: `local ref ${ref} absent` };
  return { ok: true, pr, head, ref, mainSha: fresh.state.mainSha!, ageSec: fresh.ageSec };
}

export type LocalGitChangedFilesResult =
  | { readonly ok: true; readonly pr: number; readonly head: string; readonly files: readonly string[] }
  | { readonly ok: false; readonly status: 'absent' | 'failed' | 'stale' | 'missing-ref'; readonly reason: string };

/** Local git PR changed files (`git diff --name-only <mainRef>...<prRef>`, 0 GitHub API calls). */
export function readLocalPrChangedFiles(t: SnapshotTarget, pr: number, d: LocalGitQueryDeps): LocalGitChangedFilesResult {
  const fresh = assessLocalGitLatest(d.stateRoot, t, d.policy, d.now());
  if (!fresh.ok) return { ok: false, status: fresh.status, reason: fresh.reason };
  const headRes = readLocalPrHead(t, pr, d);
  if (!headRes.ok) return headRes;
  const git = d.git ?? defaultLocalGitRunner;
  const timeoutMs = d.policy.localGitLatest.fetchTimeoutSec * 1000;
  const range = retainedAfterTimeout(fresh.state)
    ? `${headRes.mainSha}...${headRes.head}`
    : `${fresh.state.mainRef}...${headRes.ref}`;
  // GATE-CODE-REVIEW-IN-ABSENCE (#47474 r1): --no-renames — a rename lists its old path too (a gate file moved out still binds).
  const diff = git(d.repo, ['diff', '--name-only', '--no-renames', range], timeoutMs);
  if (diff.status !== 0) {
    return { ok: false, status: 'failed', reason: `git diff ${range} failed: ${localGitError(diff).trim().slice(0, 160)}` };
  }
  const files = [...new Set(diff.stdout.split('\n').map(s => s.trim()).filter(Boolean))].sort();
  return { ok: true, pr, head: headRes.head, files };
}

export type LocalGitOverlapResult =
  | { readonly ok: true; readonly prA: number; readonly prB: number; readonly sharedFiles: readonly string[]; readonly filesA: readonly string[]; readonly filesB: readonly string[] }
  | { readonly ok: false; readonly status: 'absent' | 'failed' | 'stale' | 'missing-ref'; readonly reason: string };

/** Local git file overlap between two open PRs (0 GitHub API calls). */
export function detectLocalPrOverlap(t: SnapshotTarget, prA: number, prB: number, d: LocalGitQueryDeps): LocalGitOverlapResult {
  const a = readLocalPrChangedFiles(t, prA, d);
  if (!a.ok) return a;
  const b = readLocalPrChangedFiles(t, prB, d);
  if (!b.ok) return b;
  const setB = new Set(b.files);
  const sharedFiles = a.files.filter(f => setB.has(f));
  return { ok: true, prA, prB, sharedFiles, filesA: a.files, filesB: b.files };
}

export type LocalGitLandedResult =
  | { readonly ok: true; readonly landed: true; readonly basis: 'ancestor' | 'squash-grep' | 'tree-contained'; readonly mainSha: string; readonly mergeCommit?: string }
  | { readonly ok: true; readonly landed: false; readonly mainSha: string }
  | { readonly ok: false; readonly status: 'absent' | 'failed' | 'stale'; readonly reason: string };

/** Local git landing detection against synced `origin/main` (ancestor · squash `(#<pr>)` subject · tree containment, 0 API calls). */
export function detectLocalPrLanded(t: SnapshotTarget, pr: number, d: LocalGitQueryDeps, opts: { readonly expectedHead?: string } = {}): LocalGitLandedResult {
  const fresh = assessLocalGitLatest(d.stateRoot, t, d.policy, d.now());
  if (!fresh.ok) return { ok: false, status: fresh.status, reason: fresh.reason };
  const git = d.git ?? defaultLocalGitRunner;
  const timeoutMs = d.policy.localGitLatest.fetchTimeoutSec * 1000;
  const mainSha = fresh.state.mainSha!;
  const retained = retainedAfterTimeout(fresh.state);
  const mainRef = retained ? mainSha : fresh.state.mainRef;

  let candidateHead = retained ? fresh.state.prHeads[String(pr)] ?? null : opts.expectedHead ?? null;
  if (!retained && (!candidateHead || !isSha(candidateHead))) {
    const localRef = localPrRef(pr, fresh.state.prRefPrefix);
    const refRev = git(d.repo, ['rev-parse', '--verify', localRef], timeoutMs);
    candidateHead = refRev.status === 0 && isSha(refRev.stdout.trim()) ? refRev.stdout.trim() : null;
  }

  // Every question below is asked about one commit of main: the answers stay true and are kept while a head and main stand still.
  const at = git(d.repo, ['rev-parse', '--verify', `${mainRef}^{commit}`], timeoutMs), tip = at.status === 0 && isSha(at.stdout.trim()) ? at.stdout.trim() : mainRef;
  if (candidateHead) {
    const anc = git(d.repo, ['merge-base', '--is-ancestor', candidateHead, tip], timeoutMs);
    if (anc.status === 0) return { ok: true, landed: true, basis: 'ancestor', mainSha };
  }

  // A squash of #pr lands after its head was committed: bound the history walk there (12-04 14:0x · the full walk took ~1 s per PR
  // and the land train resolves 24 PRs per pick synchronously). Unknown head = the full walk.
  const headAt = candidateHead ? git(d.repo, ['show', '-s', '--format=%ct', candidateHead], timeoutMs).stdout.trim() : '';
  const since = /^\d+$/.test(headAt) ? [`--since=${Number(headAt) - 86_400}`] : [];
  const grep = git(d.repo, ['log', tip, `--grep=(#${pr})`, ...since, '--max-count=20', '--format=%H%x09%s'], timeoutMs);
  if (grep.status === 0 && grep.stdout.trim()) {
    const exact = new RegExp(`\\(#${pr}\\)(?!\\d)`);
    for (const line of grep.stdout.split('\n')) {
      const [sha, ...rest] = line.split('\t');
      if (sha && isSha(sha) && exact.test(rest.join('\t'))) {
        return { ok: true, landed: true, basis: 'squash-grep', mainSha, mergeCommit: sha };
      }
    }
  }

  if (candidateHead && git(d.repo, ['cat-file', '-e', `${candidateHead}^{commit}`], timeoutMs).status === 0) {
    const mt = git(d.repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', tip, candidateHead], timeoutMs);
    if (mt.status === 0) {
      const mergedTree = mt.stdout.split('\n')[0]?.trim() ?? '';
      const mainTree = git(d.repo, ['rev-parse', `${tip}^{tree}`], timeoutMs).stdout.trim();
      if (mergedTree && mainTree && mergedTree === mainTree) {
        return { ok: true, landed: true, basis: 'tree-contained', mainSha };
      }
    }
  }

  return { ok: true, landed: false, mainSha };
}

export type LocalLatestPrRead =
  | { readonly ok: true; readonly source: 'local-git'; readonly landed: boolean; readonly basis?: 'ancestor' | 'squash-grep' | 'tree-contained'; readonly metadataFallback?: boolean; readonly pr: OpenPrRecord | null }
  | { readonly ok: false; readonly status: 'absent' | 'failed' | 'stale' | 'missing-ref'; readonly reason: string };

/**
 * Single local-git + shared-snapshot PR lookup (0 `gh pr view` calls):
 * 1) Strict freshness gate on local-git-latest (failed/stale → fail closed, never false latest).
 * 2) Local git landing check against synced `origin/main` → `state: 'MERGED'`.
 * 3) Shared open-PR snapshot (metadata) overlaid with local git PR head + changed files (`origin/main...pr/<N>`).
 */
export function readPrFromLocalLatest(
  t: SnapshotTarget,
  pr: number,
  d: LocalGitQueryDeps & { readonly snapshot?: { readonly fetchedAt: number; readonly prs: readonly OpenPrRecord[] } | null },
): LocalLatestPrRead {
  const now = d.now();
  const fresh = assessLocalGitLatest(d.stateRoot, t, d.policy, now);
  if (!fresh.ok) return { ok: false, status: fresh.status, reason: fresh.reason };

  const snap = d.snapshot !== undefined ? d.snapshot : readOpenPrSnapshotFile(d.stateRoot, t);
  const snapStale = snap ? (isFutureClock(snap.fetchedAt, now) || now - snap.fetchedAt > d.policy.snapshot.staleMaxSec * 1000) : false;
  const snapRow = snap && !snapStale ? snap.prs.find(p => p.number === pr) ?? null : null;

  const landed = detectLocalPrLanded(t, pr, d, snapRow ? { expectedHead: snapRow.headRefOid } : {});
  if (!landed.ok) return landed;
  if (landed.landed) {
    const headRes = readLocalPrHead(t, pr, d);
    const headRefOid = headRes.ok ? headRes.head : snapRow?.headRefOid ?? landed.mergeCommit ?? landed.mainSha;
    const record: OpenPrRecord = snapRow
      ? { ...snapRow, headRefOid, state: 'MERGED' }
      : { number: pr, headRefOid, baseRefName: 'main', isDraft: false, state: 'MERGED', title: '', files: [] };
    return { ok: true, source: 'local-git', landed: true, basis: landed.basis, pr: record };
  }

  if (!snap) return { ok: false, status: 'absent', reason: 'open-pr-snapshot absent' };
  if (snapStale) {
    const ageSec = Math.round((now - snap.fetchedAt) / 1000);
    return { ok: false, status: 'stale', reason: `open-pr-snapshot stale (${ageSec}s > ${d.policy.snapshot.staleMaxSec}s)` };
  }
  if (!snapRow) return { ok: true, source: 'local-git', landed: false, pr: null };

  let filesRes = readLocalPrChangedFiles(t, pr, d);
  if (!filesRes.ok && filesRes.status === 'missing-ref' && !retainedAfterTimeout(fresh.state)) {
    // SMART-MERGE-RESYNC-UNIFY (TC #261921): local-git-latest is fresh and fresh open-pr-snapshot has this OPEN PR.
    // Never collapse `missing-ref` to null (which breaks `eln land smart-merge <pr>` and `repair one` `stillOpen()`):
    // 1) Try one on-demand fetch of `refs/pull/<pr>/head:<ref>`; re-check landing if fetched head differs.
    if (d.onDemandFetch !== false) {
      const git = d.git ?? defaultLocalGitRunner;
      const remote = d.remote ?? 'origin';
      const ref = localPrRef(pr, fresh.state.prRefPrefix);
      const timeoutMs = d.policy.localGitLatest.fetchTimeoutSec * 1000;
      const fetched = git(d.repo, ['fetch', '--quiet', '--no-tags', remote, `+refs/pull/${pr}/head:${ref}`], timeoutMs);
      if (fetched.status === 0) {
        filesRes = readLocalPrChangedFiles(t, pr, d);
        if (filesRes.ok) {
          const postLanded = detectLocalPrLanded(t, pr, d, { expectedHead: filesRes.head });
          if (!postLanded.ok) return postLanded;
          if (postLanded.landed) {
            return {
              ok: true,
              source: 'local-git',
              landed: true,
              basis: postLanded.basis,
              pr: { ...snapRow, headRefOid: filesRes.head, state: 'MERGED' },
            };
          }
        }
      }
    }
    // 2) If still missing-ref, fall back cleanly to fresh snapshot metadata (`headRefOid`/`headRefName`/`state: 'OPEN'`).
    if (!filesRes.ok && filesRes.status === 'missing-ref') {
      return {
        ok: true,
        source: 'local-git',
        landed: false,
        metadataFallback: true,
        pr: {
          ...snapRow,
          state: 'OPEN',
        },
      };
    }
  }
  if (!filesRes.ok) return filesRes;
  return {
    ok: true,
    source: 'local-git',
    landed: false,
    pr: {
      ...snapRow,
      headRefOid: filesRes.head,
      state: 'OPEN',
      files: filesRes.files.map(path => ({ path })),
    },
  };
}
