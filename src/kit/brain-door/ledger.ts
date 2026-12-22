// kit/brain-door/ledger — the brain supply facts: `brain-observed` lines of the resource ledger (resource-ledger/events.jsonl ·
// LOOP-AGENTS §1 «새 원장 금지»), folded per host × provider × account. Pure fold ⊕ an incremental tail reader (the ledger is tens of
// MB: the first read scans for the event name only, later reads take the bytes appended since) ⊕ one append.
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import type { BrainObservation } from '../../resource-ledger/resource-observation.js';

export type BrainFact = BrainObservation;

/** One (host, provider, account) cell — account '*' = the provider as a whole (no account named). */
export interface BrainCell {
  readonly host: string;
  readonly provider: string;
  readonly account: string;
  signin: { signedIn: boolean; at: string } | null;
  /** the vendor account this login is, as last probed (null = not known) */
  login: string | null;
  lastOkAt: string | null;
  /** the vendor account that gave the last success */
  lastOkLogin: string | null;
  failures: { at: string; class: string; error: string | null; resetAt: string | null; route: string | null; consumer: string | null; login: string | null }[];
  /** when a turn here was last refused for its login · kept until a turn is answered (a later timeout says nothing about the login) */
  loginRefusedAt?: string | null;
  /** finished work — the measured success rate of this brain */
  runs?: { at: string; work: string; ok: boolean }[];
}
/** The pool name of a window that closes every model of the account (a model's own window closes only that model). */
export const ALL_MODELS = 'all models';
/** One vendor account measured through its own login (usage snapshot `logins`). */
export interface LoginUsage {
  readonly provider: string; readonly login: string; /** the name it goes by on the measuring host */ readonly account: string; readonly observedAtMs: number;
  readonly windows: readonly { readonly pool: string; readonly window: string; readonly usedPercent: number; readonly resetsAt: number | null }[];
  /** measured full without a break since — a success after this was paid for with something else than the subscription */ readonly fullSinceMs?: number;
}
export type BrainBook = ReadonlyMap<string, BrainCell>;

export const cellKey = (host: string, provider: string, account: string): string => `${host}\u0000${provider}\u0000${account}`;
const KEEP_FAILURES = 20;
/** Failure classes that say the login itself is refused. */
export const LOGIN_FAULTS: ReadonlySet<string> = new Set(['auth', 'expired', 'signin']);

/** Pure: facts (ledger order) → book. */
export function foldBrainFacts(facts: readonly BrainFact[], into: Map<string, BrainCell> = new Map()): Map<string, BrainCell> {
  for (const f of facts) {
    const account = f.account ?? '*';
    const k = cellKey(f.host, f.provider, account);
    let c = into.get(k);
    if (!c) { c = { host: f.host, provider: f.provider, account, signin: null, login: null, lastOkAt: null, lastOkLogin: null, failures: [] }; into.set(k, c); }
    // A result belongs to the account that was signed in when it happened, not to whoever is signed in when it is read.
    const login = f.login ?? c.login ?? (account === 'default' ? into.get(cellKey(f.host, f.provider, '*'))?.login ?? null : null);
    if (f.fact === 'work') { if (f.work) (c.runs ??= []).push({ at: f.at, work: f.work, ok: f.done === true }); continue; }
    if (f.fact === 'signin') { c.signin = { signedIn: f.signedIn === true, at: f.at }; c.login = f.signedIn === true ? f.login ?? c.login : null; }
    else if (f.fact === 'ok') { c.lastOkAt = f.at; c.lastOkLogin = login; c.loginRefusedAt = null; }
    else {
      if (LOGIN_FAULTS.has(f.class ?? '')) c.loginRefusedAt = f.at;
      c.failures.push({ at: f.at, class: f.class ?? 'unknown', error: f.error ?? null, resetAt: f.resetAt ?? null, route: f.route ?? null, consumer: f.consumer ?? null, login });
      if (c.failures.length > KEEP_FAILURES) c.failures.splice(0, c.failures.length - KEEP_FAILURES);
    }
  }
  return into;
}

/** Pure: per provider, how much finished work of a kind succeeded since `sinceMs`. */
export function successRates(book: BrainBook, work: string, sinceMs: number): Map<string, { ok: number; runs: number }> {
  const out = new Map<string, { ok: number; runs: number }>();
  for (const c of book.values()) for (const r of c.runs ?? []) {
    if (r.work !== work || Date.parse(r.at) < sinceMs) continue;
    const s = out.get(c.provider) ?? { ok: 0, runs: 0 };
    out.set(c.provider, { ok: s.ok + (r.ok ? 1 : 0), runs: s.runs + 1 });
  }
  return out;
}

/** Incremental reader state (one per process). */
export interface TailState { path: string; offset: number; ino: number; book: Map<string, BrainCell> }
const NEEDLE = '"brain-observed"';
const CHUNK = 4 * 1024 * 1024;

/** Read the brain facts appended since the last read (a truncated / replaced file is read again from the start). Never throws. */
export function tailBrainFacts(path: string, prev: TailState | null): TailState {
  const st: TailState = prev && prev.path === path ? prev : { path, offset: 0, ino: -1, book: new Map() };
  if (!existsSync(path)) return { ...st, offset: 0, book: new Map() };
  let fd = -1;
  try {
    fd = openSync(path, 'r');
    const s = fstatSync(fd);
    if (s.ino !== st.ino || s.size < st.offset) { st.offset = 0; st.book = new Map(); st.ino = s.ino; }
    const facts: BrainFact[] = [];
    let carry = '';
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = st.offset;
    while (pos < s.size) {
      const n = readSync(fd, buf, 0, Math.min(CHUNK, s.size - pos), pos);
      if (n <= 0) break;
      pos += n;
      const text = carry + buf.toString('utf8', 0, n);
      const lines = text.split('\n');
      carry = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.includes(NEEDLE)) continue;
        try { const o = JSON.parse(l) as BrainFact; if (o.event === 'brain-observed') facts.push(o); } catch { /* a torn line */ }
      }
    }
    // an unfinished last line is read again next time
    st.offset = pos - Buffer.byteLength(carry, 'utf8');
    foldBrainFacts(facts, st.book);
    return st;
  } catch { return st; } finally { if (fd >= 0) try { closeSync(fd); } catch { /* */ } }
}
