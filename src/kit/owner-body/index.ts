// kit/owner-body — OWNER-BODY-RESOLVE (0.4.20 P0 · OP 12-18 22:5x · 대표 23:0x «지금 바로 구현»): every assignment goes to a body that
// ACTS, not to an address. The one resolver every assignment door reads (prescription Rx · review-FAIL repair · «미회신» re-route ·
// cell assignment mail). Policy = graphs/policies/owner-body.yaml.
//
// S: 12-18 Rx and asks to TC stayed for days — TC ticks (liveness passed) but its body only observes. 31 LAND-REPAIR cells of
//    review-FAILed PRs sat with owner OP and no writer; 2/3 of 37 FAIL PRs had no authoring body left.
// C: «does it tick?» (kit/mail-door/loop-liveness) and «does its body act?» (act-body) lived apart, and each door walked deputy / up
//    in its own way (owner-liveness: first unseen · prescription-mail rerouteOf: breadth-first).
// Q: which body receives an assignment — and what when no body on the map acts?
// A: bodyVerdictOf = one verdict per address: acting (a loop whose body acts and ticked inside the shared window · or a seat) ·
//    observe-only · silent (no tick in the window) · no-body (a seat the policy lists as bodiless). resolveOwnerBody walks deputy ⊕ up
//    breadth-first (a dead deputy branch never hides an acting up) and returns the first acting body; nobody → the stand-in
//    (proxy.body) with `proxy: true` — the caller writes one «대행 요청» row (recordProxyRequest: ledger ⊕ one OP card, idempotent on
//    the key). Every assignment row records `resolved_body` (resolvedBodyField).
// 세 얼굴: 관측 = ResolvedOwnerBody {owner · resolved_body · via · path · why} on the assignment row ⊕ the proxy ledger rows /
//   판단 근거 = owner-body.yaml ⊕ the card body kind ⊕ the shared loop-liveness window ⊕ liaison-map deputy · up /
//   수복과 인계 = deputy / up takes the assignment in the same tick · nobody → the «대행 요청» row ⊕ OP card (the stand-in body).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { actBodyOf, type ActBodyFacts, type ActBodyVerdict } from './act-body.js';

export { actBodyOf, liveActBodyFacts, type ActBodyFacts, type ActBodyVerdict } from './act-body.js';

export const OWNER_BODY_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/owner-body.yaml');

export interface OwnerBodyPolicy {
  readonly observeOnlyBodies: readonly string[];
  readonly seatsWithoutBody: readonly string[];
  readonly proxy: { readonly body: string; readonly door: string | null; readonly ledger: string; readonly cardTo: string; readonly cardFrom: string };
}

const bad = (m: string): never => { throw new Error(`owner-body.yaml: ${m}`); };
const list = (v: unknown, k: string): string[] => (Array.isArray(v) && v.every(x => typeof x === 'string' && x.trim()) ? (v as string[]).map(x => x.trim()) : bad(`${k} must be a list of strings`));
const text = (v: unknown, k: string): string => (typeof v === 'string' && v.trim() ? v.trim() : bad(`${k} must be a non-empty string`));

/** Parse + validate (pure) · a broken policy is loud, never defaulted. */
export function parseOwnerBodyPolicy(raw: unknown): OwnerBodyPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('not a mapping');
  const y = raw as Record<string, unknown>;
  const p = (y.proxy && typeof y.proxy === 'object' ? y.proxy : bad('proxy must be a mapping')) as Record<string, unknown>;
  const ledger = text(p.ledger, 'proxy.ledger');
  if (ledger.startsWith('/') || ledger.split('/').includes('..') || !ledger.endsWith('.jsonl')) bad('proxy.ledger must be a *.jsonl path under the state root');
  const door = typeof p.door === 'string' && p.door.trim() ? p.door.trim() : null;
  return {
    observeOnlyBodies: list(y.observe_only_bodies, 'observe_only_bodies'),
    seatsWithoutBody: list(y.seats_without_body ?? [], 'seats_without_body').map(a => a.toUpperCase()),
    proxy: { body: text(p.body, 'proxy.body').toUpperCase(), door, ledger, cardTo: text(p.card_to, 'proxy.card_to').toUpperCase(), cardFrom: text(p.card_from, 'proxy.card_from').toUpperCase() },
  };
}
export function loadOwnerBodyPolicy(path = OWNER_BODY_POLICY_FILE): OwnerBodyPolicy {
  return parseOwnerBodyPolicy(parse(readFileSync(path, 'utf8')));
}

// ── the verdict ⊕ the walk (pure) ───────────────────────────────────────────────────────────────────────────────────────

export type BodyVerdict = 'acting' | 'observe-only' | 'silent' | 'no-body';
export interface OwnerBodyFacts {
  /** act-body verdict of the address (kit/owner-body/act-body) */
  act(address: string): ActBodyVerdict;
  /** the loop body behind the address ticked inside the shared window (kit/mail-door/loop-liveness) — read only for loops */
  ticking(address: string): boolean;
  deputy(address: string): string | null;
  up(address: string): string | null;
}

const up = (a: string): string => a.trim().replace(/^role:/iu, '').split('/')[0]!.toUpperCase();

/** One address → one verdict ⊕ why (pure). */
export function bodyVerdictOf(address: string, f: OwnerBodyFacts, p: Pick<OwnerBodyPolicy, 'seatsWithoutBody'>): { verdict: BodyVerdict; why: string } {
  const a = up(address);
  const act = f.act(a);
  if (act === 'not-a-loop') return p.seatsWithoutBody.includes(a) ? { verdict: 'no-body', why: `${a} = 몸 없는 자리(owner-body.yaml seats_without_body)` } : { verdict: 'acting', why: `${a} = 자리(seat)` };
  if (act === 'observe-only') return { verdict: 'observe-only', why: `${a} 몸 = 관측 전용(행동 안 함)` };
  return f.ticking(a) ? { verdict: 'acting', why: `${a} 몸 = 행동 · 최근 틱` } : { verdict: 'silent', why: `${a} 몸 = 틱 없음(창 밖)` };
}

export interface ResolvedOwnerBody {
  /** the address the assignment named */
  readonly owner: string;
  /** the body that receives it — an acting address, or the stand-in (proxy.body) */
  readonly resolved_body: string;
  /** succession = an explicit chain the writer named (a prescription's succession list) */
  readonly via: 'self' | 'deputy' | 'up' | 'succession' | 'proxy';
  /** the addresses visited, in order (owner first) */
  readonly path: readonly string[];
  /** null = the owner itself acts · else the verdicts that moved the assignment */
  readonly why: string | null;
  readonly proxy?: true;
}

/** THE walk (pure · every door's deputy / up order — OWNER-BODY-RESOLVE r1): breadth-first over deputy ⊕ up of every visited address
 *  (deputy before up), from `start`. Returns the visited addresses in order (start first) and the first one `accept` takes (never
 *  `start` itself — the caller judged it). A dead deputy branch never hides an acting up. */
export function walkDeputyUp(start: string, edges: { deputy(a: string): string | null; up(a: string): string | null }, accept: (a: string) => boolean):
  { found: string | null; via: 'deputy' | 'up' | null; order: string[]; from: Record<string, string> } {
  const s0 = up(start);
  const order = [s0]; const seen = new Set([s0]); const queue = [s0]; const from: Record<string, string> = {};
  for (let i = 0; queue.length && i < 32; i++) { // not-policy: a walk bound (the liaison map is a few dozen addresses)
    const cur = queue.shift()!;
    for (const [edge, n0] of [['deputy', edges.deputy(cur)], ['up', edges.up(cur)]] as const) {
      const next = n0 ? up(n0) : '';
      if (!next || seen.has(next)) continue;
      seen.add(next); order.push(next); queue.push(next); from[next] = cur;
      if (accept(next)) return { found: next, via: edge, order, from };
    }
  }
  return { found: null, via: null, order, from };
}

/** The body that receives an assignment to `owner` (pure). The owner acts → itself. Else {@link walkDeputyUp} → the first acting
 *  address not excluded. Nobody → the stand-in body, `proxy: true`. `exclude` = addresses an assignment may never name (the sender ·
 *  the organ itself) — the walk still passes THROUGH them. */
export function resolveOwnerBody(owner: string, f: OwnerBodyFacts, p: Pick<OwnerBodyPolicy, 'seatsWithoutBody' | 'proxy'>, o: { readonly exclude?: readonly string[] } = {}): ResolvedOwnerBody {
  const start = up(owner);
  const excluded = new Set((o.exclude ?? []).map(up));
  const v0 = bodyVerdictOf(start, f, p);
  if (v0.verdict === 'acting' && !excluded.has(start)) return { owner: start, resolved_body: start, via: 'self', path: [start], why: null };
  const notes = [excluded.has(start) ? `${start} 제외` : v0.why];
  const w = walkDeputyUp(start, f, a => {
    if (excluded.has(a)) { notes.push(`${a} 제외`); return false; }
    const v = bodyVerdictOf(a, f, p);
    if (v.verdict !== 'acting') notes.push(v.why);
    return v.verdict === 'acting';
  });
  if (w.found) return resolvedTo(start, w.found, w.via!, w.order, `${notes.join(' · ')} → ${w.via} ${w.found}`);
  return standIn(start, w.order, `${notes.join(' · ')} → 행동 몸 없음`, p);
}

/** THE shape of a resolved assignment to an acting body (every door builds it here — never by hand). */
export function resolvedTo(owner: string, body: string, via: ResolvedOwnerBody['via'], path: readonly string[], why: string | null): ResolvedOwnerBody {
  const o = up(owner); const b = up(body);
  return { owner: o, resolved_body: b, via: b === o ? 'self' : via, path: [...path], why: b === o ? null : why };
}
/** THE shape of an assignment nobody acts on: the stand-in body (owner-body.yaml proxy.body). */
export function standIn(owner: string, path: readonly string[], why: string, p: Pick<OwnerBodyPolicy, 'proxy'>): ResolvedOwnerBody {
  return { owner: up(owner), resolved_body: p.proxy.body, via: 'proxy', path: [...path], why: `${why} · 대행(${p.proxy.body})`, proxy: true };
}
/** The owner-body facts of a liveness reader (kit/elan-ledger/owner-liveness): 'not-a-loop' = a seat · true / false = a loop that acts
 *  and ticks / does not (the reader already applied the canonical verdict) — so resolveOwnerBody walks the reader's world. */
export function factsFromLiveness(l: { live(address: string): boolean | 'not-a-loop'; deputy(address: string): string | null; up(address: string): string | null }): OwnerBodyFacts {
  return { act: a => (l.live(a) === 'not-a-loop' ? 'not-a-loop' : 'act'), ticking: a => l.live(a) === true, deputy: a => l.deputy(a), up: a => l.up(a) };
}

/** r5 (OP 결정 · fail-closed): the fields of an assignment whose body was NOT judged (a door ran with no liveness reader). Never «self»
 *  and never a resolved_body: the row says `unverified` and carries the deputy ⊕ up search order still to be tried (the canonical
 *  breadth-first walk, nobody accepted) — the next judged pass walks it. */
export function unverifiedBodyField(owner: string, edges: { deputy(a: string): string | null; up(a: string): string | null }): { resolved_via: 'unverified'; resolved_path: string[] } {
  return { resolved_via: 'unverified', resolved_path: walkDeputyUp(owner, edges, () => false).order };
}

/** The `resolved_body` fields an assignment row carries (one shape for every door). */
export function resolvedBodyField(r: ResolvedOwnerBody): { resolved_body: string; resolved_via: ResolvedOwnerBody['via']; resolved_why?: string } {
  return { resolved_body: r.resolved_body, resolved_via: r.via, ...(r.why ? { resolved_why: r.why } : {}) };
}

// ── the stand-in: «대행 요청» row ⊕ one OP card ───────────────────────────────────────────────────────────────────────────

export interface ProxyRequestRow {
  readonly kind: 'proxy-request';
  /** one row per key — the door's own idempotent key (e.g. `orphan-fail:<pr>@<head12>` · `rx:<id>`) */
  readonly key: string;
  readonly at: string;
  /** the assignment door that asked (rx · review-fail-repair · unanswered · cell-assign) */
  readonly door: string;
  readonly owner: string;
  readonly resolved_body: string;
  readonly path: readonly string[];
  readonly why: string;
  /** what the stand-in must do (one line) */
  readonly ask: string;
  /** the formal stand-in door (owner-body.yaml proxy.door) · null = none yet (the card is the hand-off) */
  readonly proxy_door: string | null;
}

export function proxyRequestRow(o: { key: string; door: string; ask: string; resolved: ResolvedOwnerBody; now: Date }, p: Pick<OwnerBodyPolicy, 'proxy'>): ProxyRequestRow {
  return { kind: 'proxy-request', key: o.key, at: o.now.toISOString(), door: o.door, owner: o.resolved.owner, resolved_body: o.resolved.resolved_body,
    path: o.resolved.path, why: o.resolved.why ?? '', ask: o.ask, proxy_door: p.proxy.door };
}

export const proxyLedgerPath = (stateRoot: string, p: Pick<OwnerBodyPolicy, 'proxy'>): string => join(stateRoot, p.proxy.ledger);

const keysIn = (file: string): Set<string> => {
  const keys = new Set<string>();
  if (!existsSync(file)) return keys;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    try { const r = JSON.parse(line) as { key?: unknown }; if (typeof r.key === 'string') keys.add(r.key); } catch { /* a torn line */ }
  }
  return keys;
};
/** The keys already in the «대행 요청» ledger. */
export function proxyKeys(stateRoot: string, p: Pick<OwnerBodyPolicy, 'proxy'>): Set<string> { return keysIn(proxyLedgerPath(stateRoot, p)); }
/** The keys whose OP card went out (a sidecar of the ledger — `<ledger>.carded.jsonl`). */
export const proxyCardedPath = (stateRoot: string, p: Pick<OwnerBodyPolicy, 'proxy'>): string => proxyLedgerPath(stateRoot, p).replace(/\.jsonl$/u, '.carded.jsonl');

export interface ProxyCardPort { card(to: string, from: string, body: string, key: string): boolean }

/** One «대행 요청» row ⊕ one OP card per key. The row is written once (the key check and the append under one file lock — parallel
 *  callers of one key write one row). The card is retried on every later call until it went out (a failed or absent port leaves the
 *  key un-carded · the live port is itself idempotent on the mail provenance key) — `written` = the row is new · `carded` = the card
 *  went out on THIS call. */
export function recordProxyRequest(stateRoot: string, row: ProxyRequestRow, p: Pick<OwnerBodyPolicy, 'proxy'>, port?: ProxyCardPort): { written: boolean; carded: boolean } {
  const { withFileLockSync } = require('../../storage/file-lock.js') as typeof import('../../storage/file-lock.js');
  const file = proxyLedgerPath(stateRoot, p);
  const cardedFile = proxyCardedPath(stateRoot, p);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => {
    const keys = keysIn(file);
    const written = !keys.has(row.key);
    const stored = written ? row : (() => {
      for (const line of readFileSync(file, 'utf8').split('\n')) { try { const r = JSON.parse(line) as ProxyRequestRow; if (r.key === row.key) return r; } catch { /* torn */ } }
      return row;
    })();
    if (written) appendFileSync(file, `${JSON.stringify(row)}\n`);
    if (keysIn(cardedFile).has(row.key) || !port) return { written, carded: false };
    let carded = false;
    try {
      const posted = port.card(p.proxy.cardTo, p.proxy.cardFrom, `[${p.proxy.cardFrom} · 대행 요청] ${stored.door} · ${stored.owner} → 행동 몸 없음(${stored.path.join('→')}) — ${stored.ask} · 근거: ${stored.why.slice(0, 600)} · 원장 ${p.proxy.ledger} key=${stored.key}`, `owner-body:${stored.key}`);
      // port contract: true = the card is in the mail store now (posted now, or already there under the same provenance key) ·
      // false = it did not go out (retried on the next call)
      carded = posted === true;
      if (carded) appendFileSync(cardedFile, `${JSON.stringify({ key: row.key, at: new Date().toISOString() })}\n`);
    } catch { carded = false; }
    return { written, carded };
  }, { breakDeadHolder: true });
}

/** r1c: every «대행 요청» row whose card has not gone out is retried — keyed by the stored row, whatever its date (an undelivered key of
 *  yesterday is not orphaned by today's key). At most `max` per call. Returns the keys sent now. */
export function retryProxyCards(stateRoot: string, p: Pick<OwnerBodyPolicy, 'proxy'>, port: ProxyCardPort, max = 20): string[] { // not-policy: a per-call bound (a tick never floods the mail store)
  const file = proxyLedgerPath(stateRoot, p);
  if (!existsSync(file)) return [];
  const carded = keysIn(proxyCardedPath(stateRoot, p));
  const pending: ProxyRequestRow[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    try { const r = JSON.parse(line) as ProxyRequestRow; if (r.kind === 'proxy-request' && typeof r.key === 'string' && !carded.has(r.key) && !pending.some(x => x.key === r.key)) pending.push(r); } catch { /* torn */ }
  }
  return pending.slice(0, max).filter(r => recordProxyRequest(stateRoot, r, p, port).carded).map(r => r.key);
}

/** Live card port: one request mail (needs-ack) under the provenance key — the store keeps it once whatever the ledger says · a store
 *  error throws (the caller retries next call). */
export function liveProxyCardPort(storePath?: string): ProxyCardPort {
  return {
    card: (to, from, body, key) => {
      const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const { appendOnce } = require('../../msg/append-once.js') as typeof import('../../msg/append-once.js');
      const s = m.openMsgStore(storePath ?? m.defaultMsgStorePath());
      // true either way: fresh = posted now · not fresh = the store already holds this key's card (the port contract)
      try { appendOnce(s, key, () => ({ from, to, body, intent: 'request', needsAck: true, refs: [key] } as import('../../msg/msg-store.js').MessageEnvelope)); return true; }
      finally { s.close(); }
    },
  };
}

// ── live facts ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Live facts: act-body (card ⊕ registry) ⊕ the shared loop-liveness probe ⊕ liaison-map deputy / up. `actFacts` / `ticking` may be
 *  injected (scenes) — the walk and the verdict stay the live ones. */
export function liveOwnerBodyFacts(stateRoot: string, now: Date, p: Pick<OwnerBodyPolicy, 'observeOnlyBodies'> = loadOwnerBodyPolicy(),
  o: { readonly actFacts?: ActBodyFacts; readonly ticking?: (address: string) => boolean } = {}): OwnerBodyFacts {
  const { liveActBodyFacts } = require('./act-body.js') as typeof import('./act-body.js');
  const { loopBodyLive } = require('../mail-door/loop-liveness.js') as typeof import('../mail-door/loop-liveness.js');
  const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const facts = o.actFacts ?? liveActBodyFacts();
  const probe = o.ticking ?? loopBodyLive({ stateRoot, now: () => now, loopAgentOf: a => facts.agentOf(a) });
  const map = loadLiaisonMap();
  return {
    act: a => actBodyOf(a, facts, p.observeOnlyBodies),
    ticking: a => probe(a),
    deputy: a => map?.actors.get(a)?.deputy ?? null,
    up: a => map?.actors.get(a)?.up ?? null,
  };
}
