// Kit gh-governor · GitHub's own counter (GH-QUOTA-BURN-1204 · 0.4.5 P0 · 대표 12-04 06:13·06:25 KST «GitHub API 는 로컬 git 에서
// · 내부 캐시»). Incident: REST core 0/5000 at 06:10 KST (reset 06:27) while the governor ledger showed ~35 REST rows per hour —
// the ledger only sees calls through the door, so a per-hour counter of our own could never say «the account is out». The
// truth is GitHub's: `gh api rate_limit` (free — it never counts against any quota) read at most once per refresh_sec into one
// shared file, and every governed call checks it first:
//   · a kind (core = REST · graphql) at remaining 0 before its reset → every call of that kind HOLDS (exit 75 · read and write) —
//     callers wait for the reset instead of failing red or retrying into the wall;
//   · remaining at or under the read floor → reads hold, writes (ready · create · merge · comment · label) keep the floor.
// A primary limit hit observed on a call marks its kind exhausted at once (no wait for the next refresh).
//
// GH-SECOND-REST-BUCKET (12-22 19:50 KST): GitHub keeps TWO hourly REST counters for one account, both named «core», and
// `rate_limit` shows only one. At 19:57:57 commits/compare/pulls/N answered 1349/5000 left while comments, PR files, PR commits,
// check-runs, contents and git refs answered 0/5000. The door read «1349 left», called it a burst and stopped every caller for
// 2, 4, then 8 minutes. Now the second counter is read from the answer headers of one call on that side (`user`, cost 1) with
// each refresh, and a call is held by the counter its route really spends (policy rate_window.second_rest_routes).
//
// 세 얼굴: 관측 = <stateRoot>/gh-governor/rate-window.json ⊕ ledger rows o=cooldown|budget / 판단 근거 = GitHub's remaining ·
// reset ⊕ graphs/policies/gh-governor.yaml rate_window / 수복과 인계 = the reset clears the hold by itself; the refusal line
// names the reset time and the git alternatives.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';

export interface RateBucket { readonly limit: number; readonly remaining: number; /** epoch seconds */ readonly reset: number }
export interface RateWindow { readonly at: number; readonly core: RateBucket | null; readonly graphql: RateBucket | null;
  /** GH-SECOND-REST-BUCKET: the REST counter `rate_limit` does not show · absent = not read. */
  readonly core2?: RateBucket | null;
  /** Epoch ms of the last answered and of the last tried read of the second counter. */
  readonly core2At?: number; readonly core2TriedAt?: number;
  /** Routes GitHub refused for the second counter although the policy does not list them (until that counter resets). */
  readonly core2Routes?: readonly string[] }
/** The counter one governed call spends. */
export type RateBucketName = 'core' | 'core2' | 'graphql';
export interface RateWindowPolicy {
  readonly refreshSec: number; readonly restReadFloor: number; readonly graphqlReadFloor: number;
  /** Fleet pacing: reads hold while the account has spent more than limit × (elapsed share of GitHub's hour) + this burst.
   *  GitHub's counter is the one world fact every host sees — one host can no longer spend the hour in 18 minutes. 0 = off. */
  readonly restPaceBurst?: number;
  /** GH-SECOND-REST-BUCKET: normalized routes (restRoute) that spend the second REST counter · its own read floor. */
  readonly secondRestRoutes?: readonly RegExp[];
  readonly secondRestReadFloor?: number;
}

/** `/repos/o/r/issues/12/comments?per_page=1` → `issues/:n/comments` · the repo itself → `` (empty). */
export function restRoute(endpoint: string): string {
  return endpoint.replace(/^https?:\/\/[^/]+\//, '').replace(/^\//, '').replace(/[?#].*$/, '')
    .replace(/^repos\/[^/]+\/[^/]+\/?/, '').replace(/\/$/, '')
    .split('/').map(s => /^\d+$/.test(s) ? ':n' : /^[0-9a-f]{7,40}$/i.test(s) ? ':sha' : s).join('/');
}

/** The counter of one call. A route the policy does not list stays on the counter `rate_limit` shows. */
export const bucketOf = (kind: 'rest' | 'graphql', route: string | undefined, p?: RateWindowPolicy, w?: RateWindow | null): RateBucketName =>
  kind === 'graphql' ? 'graphql'
    : route !== undefined && (p?.secondRestRoutes?.some(re => re.test(route)) || (w?.core2?.remaining === 0 && w.core2Routes?.includes(route))) ? 'core2' : 'core';

/** The `X-RateLimit-*` headers of one `gh api -i` answer (a 403 carries them too) · null = not all three. */
export function parseRateHeaders(text: string): RateBucket | null {
  const n = (name: string): number => Number(new RegExp(`^x-ratelimit-${name}:\\s*(\\d+)\\s*$`, 'im').exec(text)?.[1] ?? NaN);
  return bucket({ limit: n('limit'), remaining: n('remaining'), reset: n('reset') });
}

export const rateWindowPath = (stateRoot: string): string => join(stateRoot, 'gh-governor', 'rate-window.json');

const bucket = (v: unknown): RateBucket | null => {
  const b = v as Partial<RateBucket> | null | undefined;
  return b && [b.limit, b.remaining, b.reset].every(n => typeof n === 'number' && Number.isFinite(n))
    ? { limit: b.limit!, remaining: b.remaining!, reset: b.reset! } : null;
};

/** `gh api rate_limit` JSON → the two buckets the door meters · null = not that answer. */
export function parseRateLimitAnswer(text: string, now: number): RateWindow | null {
  try {
    const r = (JSON.parse(text) as { resources?: Record<string, unknown> }).resources;
    if (!r) return null;
    const w = { at: now, core: bucket(r.core), graphql: bucket(r.graphql), ...(bucket(r.core2) ? { core2: bucket(r.core2) } : {}) };
    return w.core || w.graphql ? w : null;
  } catch { return null; }
}

/** The second counter's fields of a stored window, as they are carried from one write to the next. */
const second = (w: Partial<RateWindow> | null | undefined): Pick<RateWindow, 'core2' | 'core2At' | 'core2TriedAt' | 'core2Routes'> => ({
  ...(bucket(w?.core2) ? { core2: bucket(w!.core2) } : {}),
  ...(typeof w?.core2At === 'number' ? { core2At: w.core2At } : {}),
  ...(typeof w?.core2TriedAt === 'number' ? { core2TriedAt: w.core2TriedAt } : {}),
  ...(Array.isArray(w?.core2Routes) ? { core2Routes: w.core2Routes.filter(x => typeof x === 'string') } : {}),
});

export function readRateWindowFile(stateRoot: string): RateWindow | null {
  try {
    const w = JSON.parse(readFileSync(rateWindowPath(stateRoot), 'utf8')) as Partial<RateWindow>;
    return typeof w.at === 'number' ? { at: w.at, core: bucket(w.core), graphql: bucket(w.graphql), ...second(w) } : null;
  } catch { return null; }
}

export function writeRateWindowFile(stateRoot: string, w: RateWindow): void {
  const path = rateWindowPath(stateRoot);
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(w)}\n`);
  renameSync(tmp, path);
}

/** A primary limit hit on a call of `kind`: that bucket is 0 until its reset (kept when known, else now + 1 h — GitHub's window). */
export function markExhausted(stateRoot: string, kind: RateBucketName, nowMs: number, route?: string): RateWindow {
  const prev = readRateWindowFile(stateRoot);
  const old = prev?.[kind];
  const reset = old && old.reset * 1000 > nowMs ? old.reset : Math.ceil(nowMs / 1000) + 3600;
  const empty: RateBucket = { limit: old?.limit ?? 5000, remaining: 0, reset };
  const next: RateWindow = { at: nowMs, core: kind === 'core' ? empty : prev?.core ?? null, graphql: kind === 'graphql' ? empty : prev?.graphql ?? null,
    ...second(prev), ...(kind === 'core2' ? { core2: empty, ...(route !== undefined ? { core2Routes: [...new Set([...(prev?.core2Routes ?? []), route])] } : {}) } : {}) };
  writeRateWindowFile(stateRoot, next);
  return next;
}

/** The window, refreshed through `fetch` (the free rate_limit endpoint) when older than refreshSec · a failed fetch keeps the
 *  last file (or null: no window = no GitHub-counter gate, the ledger budgets still apply). */
export function currentRateWindow(stateRoot: string, nowMs: number, p: RateWindowPolicy, fetch: (second: boolean) => string | null, force = false): RateWindow | null {
  let file = readRateWindowFile(stateRoot);
  const recent = (at: number | undefined): boolean => at !== undefined && nowMs - at < p.refreshSec * 1000 && at <= nowMs + 5_000;
  if (!force && file && recent(file.at)) return file;
  // One refresh at a time per host; the others keep the last window.
  const unlock = lockRefresh(stateRoot);
  if (!unlock) return force ? null : file;
  try {
    // The one who held the lock before may have just written: judge the probe window by the file as it is now, not as it was.
    file = readRateWindowFile(stateRoot) ?? file;
    // `rate_limit` is free, so a forced refresh always reads it. The second counter costs one call: at most once per refresh_sec.
    const probe = !!p.secondRestRoutes && !recent(file?.core2TriedAt);
    let text: string | null = null;
    try { text = fetch(probe); } catch { text = null; }
    const read = text ? parseRateLimitAnswer(text, nowMs) : null;
    const reset = (file?.core2?.reset ?? 0) * 1000 <= nowMs;
    const kept: RateWindow = { at: nowMs, core: read ? read.core : file?.core ?? null, graphql: read ? read.graphql : file?.graphql ?? null, ...second(file),
      ...(probe ? { core2TriedAt: nowMs } : {}), ...(read?.core2 ? { core2: read.core2, core2At: nowMs } : {}), ...(reset ? { core2Routes: [] } : {}) };
    // A failed read is remembered for refreshSec too (no fetch storm); the last buckets stay (a passed reset opens them).
    try { writeRateWindowFile(stateRoot, kept); } catch { /* the window is advice — never fail a call on it */ }
    return read ? kept : force ? null : file;
  } finally { unlock(); }
}

/** A refresher that died is taken over after the longest a refresh can take (two 10 s calls). */
const REFRESH_LOCK_STALE_MS = 25_000; // not-policy: two child timeouts
function lockRefresh(stateRoot: string): (() => void) | null {
  const path = `${rateWindowPath(stateRoot)}.lock`;
  try {
    mkdirSync(join(path, '..'), { recursive: true });
    // Two tries without waiting: the second only takes over a lock that was stale. Takeover and release touch the judged file only.
    return acquireLockSync(path, { staleMs: REFRESH_LOCK_STALE_MS, maxTries: 2, retryBusyMs: 0 });
  } catch { return null; }
}

/** The real fetch: the real gh (a shim on PATH sees ELN_GH_DOOR and execs the real one). `rate_limit` costs no quota; the second
 *  REST counter is only in answer headers, so one `user` read (cost 1 of that counter) goes with it. */
export const liveRateLimitFetch = (readSecond = true): string | null => {
  const gh = (args: string[]) => spawnSync(process.env.ELN_GH_REAL || 'gh', args, {
    encoding: 'utf8', timeout: 10_000, env: { ...process.env, ELN_GH_DOOR: '1' },
  });
  const r = gh(['api', 'rate_limit']);
  if (r.status !== 0) return null;
  const b = readSecond ? parseRateHeaders(gh(['api', '-i', 'user']).stdout ?? '') : null;
  return b ? withSecondCounter(r.stdout, b) : r.stdout;
};

/** The `rate_limit` answer ⊕ the second counter. An answer that is not that JSON is passed on unchanged. */
export function withSecondCounter(text: string, core2: RateBucket): string {
  try {
    const v = JSON.parse(text) as { resources?: Record<string, unknown> };
    return v.resources ? JSON.stringify({ ...v, resources: { ...v.resources, core2 } }) : text;
  } catch { return text; }
}

/**
 * Which REST counter refused a call GitHub answered «rate limit exceeded»: `rate_limit` is read fresh, so a positive first counter is
 * true; the second one counts as positive only when it was read within refresh_sec and still above its read floor. null = both have
 * calls left, so it was a burst.
 */
export function spentRestCounter(w: RateWindow | null, route: string | undefined, nowMs: number, p: RateWindowPolicy): 'core' | 'core2' | null {
  const empty = (b: RateBucket | null | undefined): boolean => !!b && b.remaining <= 0 && b.reset * 1000 > nowMs;
  if (!p.secondRestRoutes) return !w?.core || empty(w.core) ? 'core' : null;
  if (bucketOf('rest', route, p, w) === 'core' && empty(w?.core)) return 'core';
  const alive = !!w?.core2 && w.core2.remaining > (p.secondRestReadFloor ?? p.restReadFloor) && w.core2At !== undefined && nowMs - w.core2At <= p.refreshSec * 1000;
  if (!alive) return 'core2';
  return empty(w?.core) ? 'core' : null;
}

export type RateGate = { readonly hold: false } | { readonly hold: true; readonly outcome: 'cooldown' | 'budget'; readonly what: string };

const kst = (epochSec: number): string => new Date(epochSec * 1000 + 9 * 3600_000).toISOString().slice(11, 16) + ' KST';

/** One call against GitHub's counter: exhausted kind → hold (read and write) · at or under the read floor → reads hold. */
export function rateGate(w: RateWindow | null, kind: 'rest' | 'graphql', write: boolean, nowMs: number, p: RateWindowPolicy, route?: string): RateGate {
  const which = bucketOf(kind, route, p, w);
  const b = w?.[which];
  if (!b || b.reset * 1000 <= nowMs) return { hold: false };
  const name = which === 'core2' ? 'REST core (comments · files · checks)' : kind === 'rest' ? 'REST core' : 'GraphQL';
  if (b.remaining <= 0) return { hold: true, outcome: 'cooldown', what: `GitHub ${name} quota 0/${b.limit} until reset ${kst(b.reset)} — HOLD (not a failure: retry after the reset)` };
  const floor = which === 'core2' ? p.secondRestReadFloor ?? p.restReadFloor : kind === 'rest' ? p.restReadFloor : p.graphqlReadFloor;
  if (!write && b.remaining <= floor) return { hold: true, outcome: 'budget', what: `GitHub ${name} ${b.remaining}/${b.limit} ≤ read floor ${floor} (kept for writes) until reset ${kst(b.reset)} — HOLD` };
  if (!write && kind === 'rest' && p.restPaceBurst) {
    const elapsed = Math.min(1, Math.max(0, 1 - (b.reset * 1000 - nowMs) / 3_600_000));
    const allowed = Math.round(b.limit * elapsed + p.restPaceBurst);
    const used = b.limit - b.remaining;
    if (used > allowed) return { hold: true, outcome: 'budget', what: `GitHub ${name} spent ${used}/${b.limit} ahead of the hour's pace (${allowed} allowed now, fleet-wide) until it catches up — HOLD` };
  }
  return { hold: false };
}
