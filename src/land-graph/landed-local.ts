// LAND-GRAPH-GH-CALL-BUDGET (0.4.19 P0 · 대표 12-04 «GitHub API 는 로컬 git 에서 대부분 해결 · 내부 캐시» · 12-18 14:1x «git 은 로컬
// 최신을 싱크하고 로컬에서 웬만해서 다 히스토리»). The land graph's «landed PR» door, answered locally first:
//   open   → the shared open-PR snapshot holds it → not merged (0 calls)
//   merged → local origin/main carries a squash commit whose subject ends «(#N)» (git log · 0 API calls)
//   facts  → a merged PR never changes: the first GitHub read is kept in <stateRoot>/land-graph/landed-facts.json for good
//   GitHub → only a merged PR not yet cached (or older than the local history) · at most reads_per_run per run · over = null
//            («unknown this run» — every caller already treats null as retry next tick).
// 12-18 실측: every land run spent ~140 `gh pr view` re-reading the parents of 128 open fleet proposals (most still OPEN) → the
// lane budget ran dry → guardian land slot 1 [gh-budget] → 3 lands/h.
//
// 세 얼굴: 관측 = reader.stats() (local-open · local-merged · cache · gh · budget) → last-tick.json landedReads / 판단 근거 =
// graphs/policies/land-gh-reads.yaml ⊕ the local origin/main log / 수복과 인계 = null = retry next run · an unreadable git or
// policy falls back to the budgeted GitHub read (never unbounded) · rollback = landedPr back to landedPrFromGh.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { PrInfo } from './land-graph.js';

export interface LandedReadPolicy {
  readonly readsPerRun: number;
  readonly budgetWindowSec: number;
  readonly negativeTtlSec: number;
  readonly cacheMax: number;
  /** the local origin/main window the merged index reads (git log -n) — a PR older than it asks GitHub (budgeted). */
  readonly mainLogMaxCommits: number;
}

export const landedReadPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'land-gh-reads.yaml');

/** Parse the policy text · a missing / invalid number throws (the caller decides what an unreadable policy means). */
export function parseLandedReadPolicy(text: string): LandedReadPolicy {
  const v = (parse(text) ?? {}) as Record<string, unknown>;
  const num = (key: string, min: number): number => {
    const n = v[key];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min) throw new Error(`land-gh-reads policy: invalid ${key}`);
    return n;
  };
  return { readsPerRun: num('reads_per_run', 0), budgetWindowSec: num('budget_window_sec', 1), negativeTtlSec: num('negative_ttl_sec', 0), cacheMax: num('cache_max', 1), mainLogMaxCommits: num('main_log_max_commits', 1) };
}

/** The live policy · unreadable = the strictest budget (0 GitHub reads), never unbounded. */
export function liveLandedReadPolicy(path = landedReadPolicyPath()): LandedReadPolicy {
  // 출처: #47923 — an unreadable policy = 0 GitHub reads; the other fields mirror graphs/policies/land-gh-reads.yaml
  try { return parseLandedReadPolicy(readFileSync(path, 'utf8')); } catch { return { readsPerRun: 0, budgetWindowSec: 300, negativeTtlSec: 3600, cacheMax: 3000, mainLogMaxCommits: 20_000 }; }
}

export type GitRun = (args: string[]) => { status: number | null; stdout?: string | null; error?: Error | undefined };
export interface MainMerge { readonly sha: string; readonly committedAt: string }
export interface MainMergedIndex { readonly merges: ReadonlyMap<number, MainMerge>; readonly oldestPr: number }

/** git for the index reads: the main log of a real repo is > 1 MiB (12-18 repo.git: 7 151 commits = 1.31 MB) — spawnSync's
 *  default 1 MiB maxBuffer made every read ENOBUFS (status null) → no local answer at all (#47923 r1 must). */
export const LANDED_GIT_MAX_BUFFER = 256 * 1024 * 1024; // not-policy: spawnSync stdout buffer size (bytes) — room for the bounded log, not a knob
// 출처: #47923 — one git read of the index (rev-parse · bounded log) on a loaded host
export const gitAt = (cwd: string, timeoutMs = 60_000): GitRun => args => {
  // git-spawn-allow: LAND-GRAPH-GH-CALL-BUDGET read-only index reads (rev-parse · log · merge-base) — a failure falls back to the budgeted gh read
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: LANDED_GIT_MAX_BUFFER });
  return { status: r.status, stdout: r.stdout ?? '', error: r.error };
};

const SQUASH_PR = /\(#([1-9]\d*)\)\s*$/;
const LOG_FORMAT = '--format=%H%x09%cI%x09%s';
const gitWhy = (r: ReturnType<GitRun>): string => r.error ? String(r.error.message ?? r.error).slice(0, 160) : `exit ${r.status}`;

/** `git log` lists newest first: the FIRST line naming a PR is its newest squash commit — later (older) lines never overwrite it. */
function parseLog(stdout: string, into: Map<number, MainMerge>): number {
  let oldestPr = Number.POSITIVE_INFINITY;
  for (const line of stdout.split('\n')) {
    const [sha, committedAt, ...subject] = line.split('\t');
    const m = SQUASH_PR.exec(subject.join('\t'));
    if (!sha || !committedAt || !m) continue;
    const n = Number(m[1]);
    if (n < oldestPr) oldestPr = n;
    if (!into.has(n)) into.set(n, { sha, committedAt });
  }
  return oldestPr;
}

/** PR number → its squash commit on `ref` (subject «… (#N)», newest wins) inside the newest `maxCommits` · null = git unreadable
 *  (the reason goes to `warn` — never a silent null). */
// 출처: #47923 — default window = graphs/policies/land-gh-reads.yaml main_log_max_commits
export function readMainMergedIndex(git: GitRun, ref = 'origin/main', maxCommits = 20_000, warn: (why: string) => void = () => {}): MainMergedIndex | null {
  const r = git(['log', '--first-parent', '-n', String(maxCommits), ref, LOG_FORMAT]);
  if (r.status !== 0) { warn(`git log ${ref} unreadable: ${gitWhy(r)}`); return null; }
  const merges = new Map<number, MainMerge>();
  const oldestPr = parseLog(r.stdout ?? '', merges);
  return { merges, oldestPr: Number.isFinite(oldestPr) ? oldestPr : 0 };
}

export interface MainIndexOpts {
  readonly ref?: string;
  readonly maxCommits?: number;
  /** Persisted index (tip ⊕ merges) — a later run reads only the commits after the saved tip (incremental). */
  readonly file?: string;
  readonly warn?: (why: string) => void;
  /** An unreadable git (non-repo cwd · missing ref) is not retried inside this many ms — one failed spawn per window, one warn. */
  readonly retryAfterMs?: number;
  readonly now?: () => number;
  /** a tip read less than this many ms ago is still the tip */
  readonly heldMs?: number;
}
// v2 indexes first-parent history; v1 may contain branch commits and must be rebuilt.
interface IndexFile { v: 2; tip: string; oldestPr: number; merges: Record<string, MainMerge> }

/** One index per origin/main tip · persisted · a moved tip reads only `<savedTip>..<tip>` (a non-ancestor tip = full bounded read). */
export function memoMainMergedIndex(git: GitRun, o: MainIndexOpts | string = {}): () => MainMergedIndex | null {
  const opts: MainIndexOpts = typeof o === 'string' ? { ref: o } : o;
  const ref = opts.ref ?? 'origin/main'; const max = opts.maxCommits ?? 20_000;
  const warn = opts.warn ?? (why => console.error(`[land-graph · landed-local] ${why} — landed reads fall back to the budgeted gh door`));
  let memo: { tip: string; index: MainMergedIndex } | null = null;
  let readAt = 0;
  const now = opts.now ?? Date.now;
  let failedAt: number | null = null;
  const load = (): IndexFile | null => {
    if (!opts.file) return null;
    try { const j = JSON.parse(readFileSync(opts.file, 'utf8')) as IndexFile; return j.v === 2 && typeof j.tip === 'string' && j.merges ? j : null; } catch { return null; }
  };
  const save = (tip: string, index: MainMergedIndex): void => {
    if (!opts.file) return;
    try {
      mkdirSync(dirname(opts.file), { recursive: true });
      const tmp = `${opts.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: 2, tip, oldestPr: index.oldestPr, merges: Object.fromEntries(index.merges) } satisfies IndexFile));
      renameSync(tmp, opts.file);
    } catch { /* the next run re-reads (bounded) */ }
  };
  return () => {
    if (failedAt !== null && now() - failedAt < (opts.retryAfterMs ?? 0)) return null;
    if (memo && now() - readAt < (opts.heldMs ?? 0)) return memo.index;
    const rp = git(['rev-parse', '--verify', `${ref}^{commit}`]);
    const tip = (rp.stdout ?? '').trim();
    if (rp.status !== 0 || !tip) { failedAt = now(); warn(`git rev-parse ${ref} unreadable: ${gitWhy(rp)}`); return null; }
    failedAt = null; readAt = now();
    if (memo?.tip === tip) return memo.index;
    const saved = load();
    let index: MainMergedIndex | null = null;
    if (saved && saved.tip === tip) {
      index = { merges: new Map(Object.entries(saved.merges).map(([k, v]) => [Number(k), v])), oldestPr: saved.oldestPr };
    } else if (saved && git(['merge-base', '--is-ancestor', saved.tip, tip]).status === 0) {
      // #47923 r1b must ①: a range longer than the window would be cut by -n and its oldest commits lost for good under the new
      // tip — count first; over the window (or uncountable) → the bounded full rebuild instead.
      const range = `${saved.tip}..${tip}`;
      const cnt = git(['rev-list', '--first-parent', '--count', range]);
      const count = cnt.status === 0 ? Number((cnt.stdout ?? '').trim()) : NaN;
      const r = Number.isInteger(count) && count <= max ? git(['log', '--first-parent', range, LOG_FORMAT]) : null;
      if (r?.status === 0) {
        // must ②: the range's own newest commit per PR, then the saved (older) entries only where the range has none.
        const fresh = new Map<number, MainMerge>();
        parseLog(r.stdout ?? '', fresh);
        const merges = new Map(Object.entries(saved.merges).map(([k, v]) => [Number(k), v] as const));
        for (const [n, m] of fresh) merges.set(n, m);
        index = { merges, oldestPr: saved.oldestPr };
      } else warn(r ? `git log ${range} unreadable: ${gitWhy(r)} — full read` : `range ${range} has ${Number.isInteger(count) ? count : '?'} commits (window ${max}) — full read`);
    }
    index ??= readMainMergedIndex(git, ref, max, warn);
    if (!index) { memo = null; return null; }
    memo = { tip, index };
    save(tip, index);
    return index;
  };
}

// ── merged-facts cache (a merged PR's facts are immutable) ──────────────────────────────────────────────────────────
interface CacheFile { v: 1; merged: Record<string, PrInfo>; notMerged: Record<string, number> }
export const landedFactsPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'landed-facts.json');
export const mainMergedIndexPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'main-merged-index.json');
/** What landed, by the merge commits the last landing pass saved: when each PR landed, and on which head. A PR without a merge commit there
 *  (a long-open or closed one) did not land as far as anyone knows. No API call · null = the index is not readable. */
export interface Landings { at(pr: number): string | null; heads(prs: readonly number[]): ReadonlyMap<number, string> }
export function savedLandings(stateRoot: string, git: GitRun): Landings | null {
  try {
    const j = JSON.parse(readFileSync(mainMergedIndexPath(stateRoot), 'utf8')) as IndexFile;
    if (j.v !== 2 || !j.merges || !Number.isFinite(j.oldestPr)) return null;
    return {
      at: pr => Object.hasOwn(j.merges, pr) ? j.merges[pr]!.committedAt : null,
      // GitHub keeps refs/pull/N/head of a merged PR at the head it merged. A PR git does not answer for is absent.
      heads: prs => {
        if (!prs.length) return new Map();
        const r = git(['ls-remote', 'origin', ...prs.map(n => `refs/pull/${n}/head`)]);
        return new Map(r.status === 0 ? [...(r.stdout ?? '').matchAll(/^([0-9a-f]{40})\trefs\/pull\/(\d+)\/head$/gmu)].map(m => [Number(m[2]), m[1]!] as const) : []);
      },
    };
  } catch { return null; }
}

/** Compatibility reader for callers that count PRs outside the saved index window. */
export function savedLanded(stateRoot: string): ((pr: number) => boolean) | null {
  try {
    const j = JSON.parse(readFileSync(mainMergedIndexPath(stateRoot), 'utf8')) as IndexFile;
    return j.v === 2 && j.merges && Number.isFinite(j.oldestPr) ? pr => pr < j.oldestPr || Object.hasOwn(j.merges, pr) : null;
  } catch { return null; }
}

function readCache(path: string): CacheFile {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8')) as Partial<CacheFile>;
    if (j.v === 1 && j.merged && typeof j.merged === 'object' && !Array.isArray(j.merged) &&
        Object.entries(j.merged).every(([k, p]) => p?.number === Number(k) && p.state === 'MERGED' && Array.isArray(p.files)) &&
        (j.notMerged === undefined || (j.notMerged && typeof j.notMerged === 'object' && !Array.isArray(j.notMerged) &&
          Object.values(j.notMerged).every(Number.isFinite)))) return { v: 1, merged: j.merged, notMerged: j.notMerged ?? {} };
    throw new Error('Invalid landed facts');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  return { v: 1, merged: {}, notMerged: {} };
}
function writeCache(path: string, c: CacheFile, max: number): void {
  const keep = Object.keys(c.merged).map(Number).sort((a, b) => b - a).slice(0, max);
  const out: CacheFile = { v: 1, merged: Object.fromEntries(keep.map(n => [String(n), c.merged[String(n)]!])), notMerged: c.notMerged };
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(out));
    renameSync(tmp, path);
  } catch (e) { throw new Error(`landed facts write failed: ${e}`); }
}

export interface LandedReaderDeps {
  readonly stateRoot: string;
  readonly singleRun?: boolean;
  readonly failed?: (why: string) => void;
  readonly policy: LandedReadPolicy;
  /** PR numbers in the shared open-PR snapshot · null = unknown (no snapshot). */
  readonly openNumbers: () => ReadonlySet<number> | null;
  readonly mainIndex: () => MainMergedIndex | null;
  /** The one GitHub read (landedPrFromGh): MERGED facts · null = not merged / unreadable. */
  readonly ghRead: (n: number) => PrInfo | null;
  readonly now?: () => number;
}
export interface LandedReadStats { [k: string]: number; localOpen: number; localNotOnMain: number; cache: number; gh: number; budget: number; negative: number; gitUnreadable: number }
export interface LandedReader { reserve(): boolean; landedPr(n: number): PrInfo | null; stats(): LandedReadStats }

/** The land graph's landedPr, local first · GitHub at most policy.readsPerRun per budget window. */
export function createLandedReader(d: LandedReaderDeps): LandedReader {
  const now = d.now ?? Date.now;
  const path = landedFactsPath(d.stateRoot);
  const stats: LandedReadStats = { localOpen: 0, localNotOnMain: 0, cache: 0, gh: 0, budget: 0, negative: 0, gitUnreadable: 0 };
  let windowStart = now(); let spent = 0;
  let facts: CacheFile | null | undefined;
  const reserve = () => {
    if (!d.singleRun && now() - windowStart >= d.policy.budgetWindowSec * 1000) {
      windowStart = now(); spent = 0;
    }
    if (spent >= d.policy.readsPerRun) { stats.budget++; return false; }
    spent++; stats.gh++;
    return true;
  };
  return {
    reserve,
    stats: () => ({ ...stats }),
    landedPr(n) {
      const index = d.mainIndex();
      if (!index) stats.gitUnreadable++;
      const onMain = index?.merges.get(n);
      // A squash commit on main outranks the open snapshot (a snapshot up to its ttl old may still list a just-merged PR).
      if (!onMain && d.openNumbers()?.has(n)) { stats.localOpen++; return null; }
      // Not on local main and inside its history → not merged into main (closed · other base · or merged after this run's fetch:
      // the next run's fetch shows it). Older than the history, or git unreadable → GitHub may know (budgeted).
      if (index && !onMain && n >= index.oldestPr) { stats.localNotOnMain++; return null; }
      if (facts === null) return null;
      let cache: CacheFile;
      try { cache = d.singleRun ? (facts ??= readCache(path)) : readCache(path); }
      catch (e) { if (d.singleRun) facts = null; d.failed?.(`landed facts read failed: ${e}`); return null; }
      const hit = cache.merged[String(n)];
      if (hit && (!onMain || !hit.mergeSha || hit.mergeSha === onMain.sha)) { stats.cache++; return hit; }
      const neg = cache.notMerged[String(n)];
      if (!onMain && neg !== undefined && now() - neg < d.policy.negativeTtlSec * 1000) { stats.negative++; return null; }
      if (!reserve()) return null;
      let p: PrInfo | null;
      try { p = d.ghRead(n); } catch (e) { d.failed?.(String(e)); return null; }
      if (p && p.state === 'MERGED') {
        cache.merged[String(n)] = p;
        delete cache.notMerged[String(n)];
      } else if (!onMain) cache.notMerged[String(n)] = now();
      for (const [k, at] of Object.entries(cache.notMerged)) if (now() - at >= d.policy.negativeTtlSec * 1000) delete cache.notMerged[k];
      try { writeCache(path, cache, d.policy.cacheMax); }
      catch (e) { d.failed?.(String(e)); }
      return p && p.state === 'MERGED' ? p : null;
    },
  };
}

/** PR numbers of the open-PR snapshot file (no refresh) · null = no file. */
export function snapshotOpenNumbers(read: () => { readonly prs: ReadonlyArray<{ number: number }> } | null): () => ReadonlySet<number> | null {
  return () => {
    const f = read();
    return f ? new Set(f.prs.map(p => p.number)) : null;
  };
}

/** Positive squash evidence only. A miss still needs the snapshot or a governed read. */
export function mergedOnMain(stateRoot: string, git: GitRun, heldMs = 0) {
  const index = localIndex(stateRoot, git, heldMs);
  return (pr: number) => index()?.merges.has(pr) ?? false;
}

/** Files a landed PR changed, from its squash commit on local origin/main · null = not landed there or unreadable. */
export function mergedFiles(stateRoot: string, git: GitRun): (pr: number) => string[] | null {
  const index = localIndex(stateRoot, git);
  return pr => {
    const sha = index()?.merges.get(pr)?.sha;
    if (!sha) return null;
    const r = git(['show', '--name-only', '--format=', sha]);
    return r.status === 0 ? (r.stdout ?? '').split('\n').filter(Boolean) : null;
  };
}

function localIndex(stateRoot: string, git: GitRun, heldMs = 0): () => MainMergedIndex | null {
  const policy = liveLandedReadPolicy();
  return memoMainMergedIndex(git, {
    heldMs, file: mainMergedIndexPath(stateRoot), maxCommits: policy.mainLogMaxCommits,
    retryAfterMs: policy.budgetWindowSec * 1000,
  });
}
