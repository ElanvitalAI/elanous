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
// 세 얼굴: 관측 = <stateRoot>/gh-governor/rate-window.json ⊕ ledger rows o=cooldown|budget / 판단 근거 = GitHub's remaining ·
// reset ⊕ graphs/policies/gh-governor.yaml rate_window / 수복과 인계 = the reset clears the hold by itself; the refusal line
// names the reset time and the git alternatives.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RateBucket { readonly limit: number; readonly remaining: number; /** epoch seconds */ readonly reset: number }
export interface RateWindow { readonly at: number; readonly core: RateBucket | null; readonly graphql: RateBucket | null }
export interface RateWindowPolicy {
  readonly refreshSec: number; readonly restReadFloor: number; readonly graphqlReadFloor: number;
  /** Fleet pacing: reads hold while the account has spent more than limit × (elapsed share of GitHub's hour) + this burst.
   *  GitHub's counter is the one world fact every host sees — one host can no longer spend the hour in 18 minutes. 0 = off. */
  readonly restPaceBurst?: number;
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
    const w = { at: now, core: bucket(r.core), graphql: bucket(r.graphql) };
    return w.core || w.graphql ? w : null;
  } catch { return null; }
}

export function readRateWindowFile(stateRoot: string): RateWindow | null {
  try {
    const w = JSON.parse(readFileSync(rateWindowPath(stateRoot), 'utf8')) as Partial<RateWindow>;
    return typeof w.at === 'number' ? { at: w.at, core: bucket(w.core), graphql: bucket(w.graphql) } : null;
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
export function markExhausted(stateRoot: string, kind: 'core' | 'graphql', nowMs: number): RateWindow {
  const prev = readRateWindowFile(stateRoot);
  const old = prev?.[kind];
  const reset = old && old.reset * 1000 > nowMs ? old.reset : Math.ceil(nowMs / 1000) + 3600;
  const empty: RateBucket = { limit: old?.limit ?? 5000, remaining: 0, reset };
  const next: RateWindow = { at: nowMs, core: kind === 'core' ? empty : prev?.core ?? null, graphql: kind === 'graphql' ? empty : prev?.graphql ?? null };
  writeRateWindowFile(stateRoot, next);
  return next;
}

/** The window, refreshed through `fetch` (the free rate_limit endpoint) when older than refreshSec · a failed fetch keeps the
 *  last file (or null: no window = no GitHub-counter gate, the ledger budgets still apply). */
export function currentRateWindow(stateRoot: string, nowMs: number, p: RateWindowPolicy, fetch: () => string | null, force = false): RateWindow | null {
  const file = readRateWindowFile(stateRoot);
  if (!force && file && nowMs - file.at < p.refreshSec * 1000 && file.at <= nowMs + 5_000) return file;
  let text: string | null = null;
  try { text = fetch(); } catch { text = null; }
  const fresh = text ? parseRateLimitAnswer(text, nowMs) : null;
  if (!fresh) {
    // A failed read is remembered for refreshSec too (no fetch storm); the last buckets stay (a passed reset opens them).
    try { writeRateWindowFile(stateRoot, { at: nowMs, core: file?.core ?? null, graphql: file?.graphql ?? null }); } catch { /* advice only */ }
    return file;
  }
  try { writeRateWindowFile(stateRoot, fresh); } catch { /* the window is advice — never fail a call on it */ }
  return fresh;
}

/** The real fetch: the real gh (a shim on PATH sees ELN_GH_DOOR and execs the real one) · the endpoint costs no quota. */
export const liveRateLimitFetch = (): string | null => {
  const r = spawnSync(process.env.ELN_GH_REAL || 'gh', ['api', 'rate_limit'], {
    encoding: 'utf8', timeout: 10_000, env: { ...process.env, ELN_GH_DOOR: '1' },
  });
  return r.status === 0 ? r.stdout : null;
};

export type RateGate = { readonly hold: false } | { readonly hold: true; readonly outcome: 'cooldown' | 'budget'; readonly what: string };

const kst = (epochSec: number): string => new Date(epochSec * 1000 + 9 * 3600_000).toISOString().slice(11, 16) + ' KST';

/** One call against GitHub's counter: exhausted kind → hold (read and write) · at or under the read floor → reads hold. */
export function rateGate(w: RateWindow | null, kind: 'rest' | 'graphql', write: boolean, nowMs: number, p: RateWindowPolicy): RateGate {
  const b = w?.[kind === 'rest' ? 'core' : 'graphql'];
  if (!b || b.reset * 1000 <= nowMs) return { hold: false };
  const name = kind === 'rest' ? 'REST core' : 'GraphQL';
  if (b.remaining <= 0) return { hold: true, outcome: 'cooldown', what: `GitHub ${name} quota 0/${b.limit} until reset ${kst(b.reset)} — HOLD (not a failure: retry after the reset)` };
  const floor = kind === 'rest' ? p.restReadFloor : p.graphqlReadFloor;
  if (!write && b.remaining <= floor) return { hold: true, outcome: 'budget', what: `GitHub ${name} ${b.remaining}/${b.limit} ≤ read floor ${floor} (kept for writes) until reset ${kst(b.reset)} — HOLD` };
  if (!write && kind === 'rest' && p.restPaceBurst) {
    const elapsed = Math.min(1, Math.max(0, 1 - (b.reset * 1000 - nowMs) / 3_600_000));
    const allowed = Math.round(b.limit * elapsed + p.restPaceBurst);
    const used = b.limit - b.remaining;
    if (used > allowed) return { hold: true, outcome: 'budget', what: `GitHub ${name} spent ${used}/${b.limit} ahead of the hour's pace (${allowed} allowed now, fleet-wide) until it catches up — HOLD` };
  }
  return { hold: false };
}
