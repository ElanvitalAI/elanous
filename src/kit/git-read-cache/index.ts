// kit/git-read-cache — WORK-NEXT-GIT-SINGLE-FLIGHT (대표 12-02 11:1x «부하가 너무 크네요»):
//   S: mshq (18 cores) at load 150 — top #1 = `eln work next --seat HAND-01` (95% CPU) with dozens of 1-second `git`
//      children at once; the remote hands (msb1 · minim5) reach HQ through the .hq-bin wrapper, so moving a hand off mshq did
//      not move its «next cell» read: every hand's poll ran git on mshq. A 5 s sample: `git log -1 --format=%ct <sha>` per
//      commit from loop bodies (8) · fed kpi (7) · fed snapshot (5) · work next (4) · els side serve.
//   C: each door re-derived git facts per process (and per walked board): the full first-parent merge log of origin/main
//      (31k commits · 4.6 MB · ~0.6 s) once per board, the PR ref table, the 7-day churn, one commit time per sha. Nothing was
//      shared between the 20 hands that ask in the same minute.
//   Q: how do N processes asking the same git question at the same moment cost one git call — and a repeat cost none?
//   A: one cross-process cache under the state root:
//      ① {@link sharedRead} — a JSON result per key with a TTL (and an optional validity key, e.g. the origin/main tip read
//         from the ref FILES — no git); a miss takes an O_EXCL lock (storage/file-lock) and computes; the other callers wait
//         for that result (single-flight) instead of running their own git; a wedged/dead holder is reclaimed.
//      ② {@link commitTimes} — sha → commit time (immutable: no TTL) in one append-only file shared by every process; only the
//         missing shas go to git, all in ONE `git log --no-walk=unsorted --format=%H %ct` (single-flighted per missing set).
//      ③ {@link readRefSha} — a ref's sha from loose refs ⊕ packed-refs (bare repo · checkout · linked worktree), no git.
// 세 얼굴: 관측 = debug `git-read-cache` (hit · computed · waited · fallback) · 판단 근거 = policy.yaml TTLs ⊕ the ref tip ·
//          수복과 인계 = any cache fault (unreadable · unwritable · lock timeout) = the caller computes itself (the pre-fix read;
//          never a wrong answer, only a slower one).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { acquireLockSync } from '../../storage/file-lock.js';

export interface GitReadCachePolicy {
  /** a second caller waits this long for the running computation before computing itself */
  readonly waitMs: number;
  /** a lock older than this is reclaimed even when its holder is alive */
  readonly staleLockMs: number;
  /** poll interval while waiting */
  readonly pollMs: number;
  /** per-key TTLs (ms) — the doors name their key kind */
  readonly ttlMs: Readonly<Record<string, number>>;
}

// 출처: src/kit/git-read-cache/policy.yaml — used only when that file is unreadable (the shipped values).
const FALLBACK: GitReadCachePolicy = { waitMs: 20_000, staleLockMs: 60_000, pollMs: 50, ttlMs: {} };
const POLICY_PATH = join(import.meta.dir, 'policy.yaml');

let policyMemo: GitReadCachePolicy | undefined;
export function loadGitReadCachePolicy(path: string = POLICY_PATH): GitReadCachePolicy {
  if (path === POLICY_PATH && policyMemo) return policyMemo;
  let out = FALLBACK;
  try {
    const y = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
    const ttl: Record<string, number> = {};
    if (y.ttl_ms && typeof y.ttl_ms === 'object') for (const [k, v] of Object.entries(y.ttl_ms as Record<string, unknown>)) if (typeof v === 'number' && v >= 0) ttl[k] = v;
    out = { waitMs: num(y.wait_ms, FALLBACK.waitMs), staleLockMs: num(y.stale_lock_ms, FALLBACK.staleLockMs), pollMs: Math.max(1, num(y.poll_ms, FALLBACK.pollMs)), ttlMs: ttl };
  } catch { /* the fallback */ }
  if (path === POLICY_PATH) policyMemo = out;
  return out;
}

/** The TTL of a key kind (policy `ttl_ms.<kind>`) · unknown kind = 0 (no reuse — only single-flight). */
export function gitReadTtlMs(kind: string, policy: GitReadCachePolicy = loadGitReadCachePolicy()): number {
  return policy.ttlMs[kind] ?? 0;
}

/** Cache directory: `ELANOUS_GIT_READ_CACHE_DIR` (tests) or `<state root>/cache/git-read`. */
export function gitReadCacheDir(): string {
  const env = process.env.ELANOUS_GIT_READ_CACHE_DIR?.trim();
  if (env) return env;
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  return join(effectiveInstanceRoot(), 'cache', 'git-read');
}

const log = (event: string, data: Record<string, unknown>): void => {
  try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('git-read-cache', event, data); } catch { /* fail-open */ }
};

const sleepSync = (ms: number): void => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait */ } };
const keyFile = (dir: string, key: string): string => join(dir, 'shared', `${createHash('sha1').update(key).digest('hex').slice(0, 20)}.json`);

interface Entry<T> { readonly key: string; readonly at: number; readonly valid?: string; readonly value: T }

function readEntry<T>(path: string, key: string): Entry<T> | null {
  try {
    const e = JSON.parse(readFileSync(path, 'utf8')) as Entry<T>;
    return e && e.key === key && Number.isFinite(e.at) ? e : null;
  } catch { return null; }
}

export interface SharedReadOpts {
  readonly ttlMs: number;
  /** a validity token (e.g. the origin/main tip): a cached value with another token is a miss whatever its age */
  readonly valid?: string;
  readonly dir?: string;
  readonly now?: () => number;
  readonly policy?: GitReadCachePolicy;
}

export type SharedReadSource = 'hit' | 'computed' | 'waited' | 'fallback';

/**
 * One value per `key` shared by every process: fresh (age < ttlMs and the same `valid` token) → served without computing ·
 * else one process computes under the lock while the others wait for its result. `compute` must return JSON-serializable data.
 * Any cache fault → `compute()` in this process (fail-open). A `compute` that throws is not cached (the error propagates).
 */
export function sharedRead<T>(key: string, opts: SharedReadOpts, compute: () => T): T {
  return sharedReadWithSource(key, opts, compute).value;
}

export function sharedReadWithSource<T>(key: string, opts: SharedReadOpts, compute: () => T): { value: T; source: SharedReadSource } {
  const now = opts.now ?? (() => Date.now());
  const policy = opts.policy ?? loadGitReadCachePolicy();
  let dir: string;
  try { dir = opts.dir ?? gitReadCacheDir(); } catch { return { value: compute(), source: 'fallback' }; }
  const path = keyFile(dir, key);
  const fresh = (): Entry<T> | null => {
    const e = readEntry<T>(path, key);
    if (!e) return null;
    if (opts.valid !== undefined && e.valid !== opts.valid) return null;
    if (opts.valid === undefined && !(now() - e.at < opts.ttlMs)) return null;
    if (opts.valid !== undefined && opts.ttlMs > 0 && !(now() - e.at < opts.ttlMs)) return null;
    return e;
  };
  const hit = fresh();
  if (hit) return { value: hit.value, source: 'hit' };
  try { mkdirSync(dirname(path), { recursive: true }); } catch { return { value: compute(), source: 'fallback' }; }
  const started = now();
  for (;;) {
    let release: (() => void) | null = null;
    try { release = acquireLockSync(`${path}.lock`, { staleMs: policy.staleLockMs, breakDeadHolder: true, maxTries: 1, retryBusyMs: 1 }); }
    catch { release = null; }
    if (release) {
      try {
        const again = fresh(); // a holder that finished between our read and our lock
        if (again) return { value: again.value, source: 'waited' };
        const value = compute();
        try {
          const tmp = `${path}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify({ key, at: now(), ...(opts.valid !== undefined ? { valid: opts.valid } : {}), value } satisfies Entry<T>));
          renameSync(tmp, path);
        } catch (e) { log('write-failed', { key, error: e instanceof Error ? e.message : String(e) }); }
        log('computed', { key });
        return { value, source: 'computed' };
      } finally { release(); }
    }
    if (now() - started >= policy.waitMs) break;
    sleepSync(policy.pollMs);
    const done = fresh();
    if (done) return { value: done.value, source: 'waited' };
  }
  log('fallback', { key, reason: 'wait-timeout' });
  return { value: compute(), source: 'fallback' };
}

// ── ③ ref sha without git ──────────────────────────────────────────────────────────────────────────────────────────

/** The git common dir of `repo` (bare · checkout · linked worktree) · null = not a repository root. */
export function gitCommonDir(repo: string): string | null {
  try {
    if (existsSync(join(repo, 'HEAD')) && existsSync(join(repo, 'refs')) && existsSync(join(repo, 'objects'))) return repo; // bare
    const dotgit = join(repo, '.git');
    const st = statSync(dotgit);
    if (st.isDirectory()) return dotgit;
    const m = /^gitdir:\s*(.+)\s*$/mu.exec(readFileSync(dotgit, 'utf8'));
    if (!m) return null;
    const gitdir = isAbsolute(m[1]!) ? m[1]! : resolve(repo, m[1]!);
    const common = join(gitdir, 'commondir');
    return existsSync(common) ? resolve(gitdir, readFileSync(common, 'utf8').trim()) : gitdir;
  } catch { return null; }
}

/** `ref` (full name, e.g. refs/remotes/origin/main) → its sha from loose refs ⊕ packed-refs · null = absent/unreadable. */
export function readRefSha(repo: string, ref: string): string | null {
  const common = gitCommonDir(repo);
  if (!common) return null;
  try {
    const loose = join(common, ref);
    if (existsSync(loose)) {
      const v = readFileSync(loose, 'utf8').trim();
      if (/^[0-9a-f]{40}$/u.test(v)) return v;
      const sym = /^ref:\s*(\S+)$/u.exec(v);
      return sym ? readRefSha(repo, sym[1]!) : null;
    }
    const packed = join(common, 'packed-refs');
    if (!existsSync(packed)) return null;
    for (const line of readFileSync(packed, 'utf8').split('\n')) {
      if (line.endsWith(` ${ref}`)) { const sha = line.slice(0, 40); return /^[0-9a-f]{40}$/u.test(sha) ? sha : null; }
    }
  } catch { /* unreadable */ }
  return null;
}

/** Whether `repo` is a repository root whose refs this module can read (absent ref then means «no such ref»). */
export const refsReadable = (repo: string): boolean => gitCommonDir(repo) !== null;

// ── ② commit times (immutable) ─────────────────────────────────────────────────────────────────────────────────────

export type CommitTimeGit = (repo: string, shas: readonly string[]) => Map<string, number>;

/** The batch reader of kit/feature-overlap (`commitTimesBatch` · one `cat-file --batch-check` ⊕ one `log --no-walk` per 256
 *  shas · GIT_NO_LAZY_FETCH — repo.git is a partial clone: an absent head must not become a network fetch) in seconds. */
export const liveCommitTimeGit: CommitTimeGit = (repo, shas) => {
  const fo = require('../feature-overlap/git.js') as typeof import('../feature-overlap/git.js');
  return batchSeconds(fo.commitTimesBatch(fo.spawnGit, repo, shas, 30_000));
};
const batchSeconds = (ms: Map<string, number | null>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [h, at] of ms) if (at !== null && at > 0) out.set(h, Math.floor(at / 1000));
  return out;
};

/**
 * `commitTimesBatch`-shaped answer (sha → ms · present = has key) over the shared file: known shas from the file, the rest
 * through `batch` (single-flighted across processes) and appended. For the live overlap map's PR heads.
 */
export function commitPresenceMs(repo: string, shas: readonly string[], batch: (repo: string, shas: readonly string[]) => Map<string, number | null>, opts: Omit<CommitTimesOpts, 'git'> = {}): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const [h, s] of commitTimes(repo, shas, { ...opts, git: (r, s2) => batchSeconds(batch(r, s2)) })) out.set(h, s * 1000);
  return out;
}

const ctMemo = new Map<string, { size: number; map: Map<string, number> }>();
function readTimes(file: string): Map<string, number> {
  let size = -1;
  try { size = statSync(file).size; } catch { return new Map(); }
  const m = ctMemo.get(file);
  if (m && m.size === size) return m.map;
  const map = new Map<string, number>();
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const [h, t] = line.split('\t');
      const s = Number(t);
      if (h && h.length === 40 && Number.isFinite(s) && s > 0) map.set(h, s);
    }
  } catch { /* torn read → what we have */ }
  ctMemo.set(file, { size, map });
  return map;
}

export interface CommitTimesOpts { readonly dir?: string; readonly git?: CommitTimeGit; readonly policy?: GitReadCachePolicy; readonly now?: () => number;
  /** never run git: only what the shared file already knows */
  readonly cacheOnly?: boolean }

/**
 * sha → commit time (epoch SECONDS) for `shas` in `repo`. Known shas come from the shared file (no git); the missing ones
 * go to git in one batched call, single-flighted across processes (20 hands asking the same heads → one git), and are
 * appended to the file. A sha git does not know is absent from the result (asked again next time).
 */
export function commitTimes(repo: string, shas: readonly string[], opts: CommitTimesOpts = {}): Map<string, number> {
  const want = [...new Set(shas.map(s => s.trim().toLowerCase()).filter(s => /^[0-9a-f]{40}$/u.test(s)))];
  const out = new Map<string, number>();
  if (!want.length) return out;
  let dir: string | null = null;
  try { dir = opts.dir ?? gitReadCacheDir(); } catch { dir = null; }
  const file = dir ? join(dir, 'commit-time.tsv') : null;
  const known = file ? readTimes(file) : new Map<string, number>();
  const missing: string[] = [];
  for (const s of want) { const t = known.get(s); if (t !== undefined) out.set(s, t); else missing.push(s); }
  if (!missing.length || opts.cacheOnly) return out;
  const git = opts.git ?? liveCommitTimeGit;
  const fetchMissing = (): Array<[string, number]> => {
    // re-read inside the flight: another process may have appended them meanwhile
    const now = file ? readTimes(file) : new Map<string, number>();
    const still = missing.filter(s => !now.has(s));
    const got = still.length ? git(repo, still) : new Map<string, number>();
    if (file && got.size) {
      try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, [...got].map(([h, t]) => `${h}\t${t}\n`).join('')); } catch { /* unwritable → result only */ }
    }
    return [...missing.map(s => [s, now.get(s) ?? got.get(s)] as const).filter((p): p is [string, number] => p[1] !== undefined)];
  };
  const pairs = dir
    ? sharedRead(`commit-time:${repo}:${createHash('sha1').update(missing.join(',')).digest('hex')}`, { ttlMs: gitReadTtlMs('commit_time_flight', opts.policy), dir, ...(opts.now ? { now: opts.now } : {}), ...(opts.policy ? { policy: opts.policy } : {}) }, fetchMissing)
    : fetchMissing();
  for (const [h, t] of pairs) out.set(h, t);
  return out;
}

/** Test seam: forget the in-process memos (policy · commit-time file). */
export function resetGitReadCacheMemo(): void { ctMemo.clear(); policyMemo = undefined; }

// ── a git runner that never spawns ─────────────────────────────────────────────────────────────────────────────────

/**
 * A `(cwd, args, timeoutMs, opts?) → { status, out }` git runner (kit/feature-overlap GitRunner shape) that NEVER spawns git:
 * commit presence ⊕ commit time answer from the shared commit-time file ({@link commitTimes} cacheOnly) — `cat-file -e
 * <sha>^{commit}` · `log -1 --format=%ct <sha>` · `cat-file --batch-check` (stdin) · `log --no-walk… --format=%H %ct <sha…>`;
 * every other command answers «unavailable» (status null), which the readers already treat as an unreadable source.
 * `calls` counts what was asked (the test's «0 git processes» is that nothing reached spawn).
 */
export function cacheOnlyGitRunner(opts: { dir?: string } = {}): ((cwd: string, args: readonly string[], timeoutMs: number, callOpts?: { readonly input?: string }) => { status: number | null; out: string }) & { calls: number } {
  const SHA_RE = /^[0-9a-f]{40}$/iu;
  const times = (repo: string, shas: readonly string[]): Map<string, number> => commitTimes(repo, shas, { cacheOnly: true, ...(opts.dir ? { dir: opts.dir } : {}) });
  const run = ((cwd: string, args: readonly string[], _t: number, callOpts?: { readonly input?: string }) => {
    run.calls++;
    const [cmd, ...rest] = args;
    if (cmd === 'cat-file' && rest[0] === '-e' && rest[1]) {
      const sha = rest[1].replace(/\^\{commit\}$/u, '');
      return { status: SHA_RE.test(sha) && times(cwd, [sha]).size ? 0 : 1, out: '' };
    }
    if (cmd === 'cat-file' && rest[0]?.startsWith('--batch-check')) {
      const shas = (callOpts?.input ?? '').split('\n').map(s => s.trim()).filter(Boolean);
      const known = times(cwd, shas);
      return { status: 0, out: shas.map(s => (known.has(s.toLowerCase()) ? `${s} commit` : `${s} missing`)).join('\n') + '\n' };
    }
    if (cmd === 'log') {
      const fmt = rest.find(a => a.startsWith('--format='));
      const shas = rest.filter(a => SHA_RE.test(a));
      if (!shas.length || !fmt) return { status: null, out: '' };
      const known = times(cwd, shas);
      if (fmt === '--format=%ct' && shas.length === 1) { const t = known.get(shas[0]!.toLowerCase()); return t ? { status: 0, out: `${t}\n` } : { status: 128, out: '' }; }
      if (fmt === '--format=%H %ct') return { status: 0, out: shas.flatMap(s => { const t = known.get(s.toLowerCase()); return t ? [`${s.toLowerCase()} ${t}`] : []; }).join('\n') + '\n' };
      return { status: null, out: '' };
    }
    return { status: null, out: '' };
  }) as ((cwd: string, args: readonly string[], timeoutMs: number, callOpts?: { readonly input?: string }) => { status: number | null; out: string }) & { calls: number };
  run.calls = 0;
  return run;
}
