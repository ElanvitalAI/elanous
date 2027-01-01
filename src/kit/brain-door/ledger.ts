// kit/brain-door/ledger — the brain supply facts: `brain-observed` lines of the resource ledger (resource-ledger/events.jsonl ·
// LOOP-AGENTS §1 «새 원장 금지»), folded per host × provider × account. Pure fold ⊕ an incremental tail reader (the ledger is tens of
// MB: the first read scans for the event name only, later reads take the bytes appended since) ⊕ one append.
import { codexRefusedAccount } from '../resource-facts/codex-account-refusal.js';
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import type { BrainObservation } from '../../resource-ledger/resource-observation.js';

export type BrainFact = BrainObservation;

/** One (host, provider, account) cell — account '*' = the provider as a whole (no account named). */
export interface BrainCell {
  readonly host: string;
  readonly provider: string;
  readonly account: string;
  signin: { signedIn: boolean; at: string; loginHash?: string } | null;
  /** the vendor account this login is, as last probed (null = never told · UNREAD_LOGIN = the last probe could not read it) */
  login: string | null;
  lastOkAt: string | null;
  /** the vendor account that gave the last success */
  lastOkLogin: string | null;
  failures: { loginHash?: string | null; at: string; class: string; error: string | null; resetAt: string | null; route: string | null; consumer: string | null; login: string | null; looksLike?: string }[];
  /** when a turn here was last refused for its login · kept until a turn is answered (a later timeout says nothing about the login) */
  loginRefusedAt?: string | null;
  /** finished work — the measured success rate of this brain */
  runs?: { at: string; work: string; ok: boolean; body: string; /** the brain gave no answer */ fault?: true }[];
}
/** The pool name of a window that closes every model of the account (a model's own window closes only that model). */
export const ALL_MODELS = 'all models';
/** A login that is there and whose account cannot be read: the row says so, or the name read before would go on answering for it. It has
 *  the form of an account name because a reader of an older build refuses a row with any other form. */
export const UNREAD_LOGIN = '00000000';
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
    // A refusal names its account, also in a row an older process wrote without one or under the account that was asked for: it holds the named one only.
    const account = (f.fact === 'fail' && f.error ? codexRefusedAccount(f.error) : null) ?? f.account ?? '*';
    const k = cellKey(f.host, f.provider, account);
    let c = into.get(k);
    if (!c) { c = { host: f.host, provider: f.provider, account, signin: null, login: null, lastOkAt: null, lastOkLogin: null, failures: [] }; into.set(k, c); }
    // A result belongs to the account that was signed in when it happened, not to whoever is signed in when it is read.
    const login = f.login ?? c.login ?? (account === 'default' ? into.get(cellKey(f.host, f.provider, '*'))?.login ?? null : null);
    if (f.fact === 'work') { if (f.work) (c.runs ??= []).push({ at: f.at, work: f.work, ok: f.done === true, body: bodyOfRoute(f.route), ...(f.fault === true ? { fault: true as const } : {}) }); continue; }
    if (f.fact === 'signin') { c.signin = { signedIn: f.signedIn === true, at: f.at, loginHash: f.loginHash ?? undefined }; c.login = f.signedIn === true ? f.login ?? c.login : f.login === UNREAD_LOGIN ? UNREAD_LOGIN : null; }
    else if (f.fact === 'ok') { c.lastOkAt = f.at; c.lastOkLogin = login; c.loginRefusedAt = null; }
    else {
      if (LOGIN_FAULTS.has(f.class ?? '')) c.loginRefusedAt = f.at;
      c.failures.push({ loginHash: f.loginHash !== undefined ? f.loginHash : c.signin?.loginHash, at: f.at, class: f.class ?? 'unknown', error: f.error ?? null, resetAt: f.resetAt ?? null, route: f.route ?? null, consumer: f.consumer ?? null, login, ...(f.looksLike ? { looksLike: f.looksLike } : {}) });
      if (c.failures.length > KEEP_FAILURES) c.failures.splice(0, c.failures.length - KEEP_FAILURES);
    }
  }
  return into;
}

/** Pure: how many reports about this route since `sinceMs` sounded like a supply fault but held no answer of a call. */
export const unreadFaults = (book: BrainBook, provider: string, route: string, sinceMs: number): number =>
  // One report can be in the book twice: folded when it was written, and read back from the file.
  new Set([...book.values()].filter(c => c.provider === provider).flatMap(c => c.failures).filter(f => f.looksLike && f.route === route && Date.parse(f.at) >= sinceMs).map(f => `${f.at} ${f.consumer}`)).size;

/** Which kind of body a work fact is about: a mission writes its route as `mission:<agent>`, a capsule as the catalog's route. */
export const bodyOfRoute = (route: string | undefined): string => route?.startsWith('mission:') ? 'mission' : 'capsule';

/** Pure: how often this brain itself gave no answer since its last result in this body, on `host` and on how many servers. One result makes it 0:
 *  one on the server for `here`, one anywhere for `servers`. A run that ended because of its goal or its server neither counts nor clears. */
export function brainFaults(book: BrainBook, work: string, provider: string, body: string, sinceMs: number, host: string): { here: number; servers: number } {
  const runs = [...book.values()].filter(c => c.provider === provider).flatMap(c => (c.runs ?? []).map(r => ({ ...r, host: c.host })))
    .filter(r => r.work === work && r.body === body && Date.parse(r.at) >= sinceMs).reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const lost = (rows: typeof runs) => { const last = rows.findIndex(r => r.ok); return (last < 0 ? rows : rows.slice(0, last)).filter(r => r.fault); };
  // The process that reports a run holds its row twice: once at once, once from the file.
  return { here: new Set(lost(runs.filter(r => r.host === host)).map(r => r.at)).size, servers: new Set(lost(runs).map(r => r.host)).size };
}

/** Pure: from when finished work counts in a success rate: the newest install, never further back than the policy's window (CEO 12-22: a rate
 *  counts only runs of the installed version). Old runs outweighed new ones: 1,900 of codex against 46 of agy on 12-25. */
export const successSince = (windowDays: number, nowMs: number, installedAtMs?: number): number => Math.max(nowMs - windowDays * 86_400_000, installedAtMs ?? 0);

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
const NEEDLE = Buffer.from('"brain-observed"');
const NEWLINE = 0x0a;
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
    // BRAIN-CHOICE-READS-ITS-ROWS: the ledger is 125 MB and ≈ 1 % of its rows are brain facts. Only their lines are decoded.
    let buf = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, s.size - st.offset)));
    while (st.offset < s.size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, s.size - st.offset), st.offset);
      if (n <= 0) break;
      const whole = buf.subarray(0, n).lastIndexOf(NEWLINE) + 1;
      if (whole === 0) { // one row longer than the block, or an unfinished last line (read again next time)
        if (st.offset + n >= s.size) break;
        buf = Buffer.allocUnsafe(Math.min(buf.length * 2, s.size - st.offset));
        continue;
      }
      const block = buf.subarray(0, whole);
      for (let at = block.indexOf(NEEDLE); at >= 0;) {
        const end = block.indexOf(NEWLINE, at);
        try { const o = JSON.parse(block.toString('utf8', block.lastIndexOf(NEWLINE, at) + 1, end)) as BrainFact; if (o.event === 'brain-observed') facts.push(o); } catch { /* a torn line */ }
        at = block.indexOf(NEEDLE, end);
      }
      st.offset += whole;
    }
    foldBrainFacts(facts, st.book);
    return st;
  } catch { return st; } finally { if (fd >= 0) try { closeSync(fd); } catch { /* */ } }
}
