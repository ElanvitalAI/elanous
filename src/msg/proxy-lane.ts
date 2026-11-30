/**
 * CLAUDE-OP-PROXY-LANE (CEO 11-26 18:3x · 내부 문서 `CLAUDE-OP-PROXY` §A1) — the proxy's own mail lane.
 *
 * S: every CLAUDE-OP → OP post (directive, decision, info) became a coach note — one line per 30 min, not mail.
 * C: the proxy must reach an idle OP fast (just below the CEO's own words) without becoming a new flood source.
 *    PROXY-LANE-P0-EXEMPT (CEO 11-30 23:1x «상한이라는 개념이 이상하다»): a count budget (6/h) folded the 7th post — a P0
 *    incident and OP's 21:00 retro agenda — into a 30-min coach line. Importance, not a count, decides the lane.
 * Q: which proxy posts are mail now, which wait for the receiver's next turn, and what is refused?
 * A: a post from a proxy seat whose kind is on PROXY_LANE_KINDS rides the lane — never folded by count:
 *    · duplicate — the same dedupe key (body, or an explicit `dedupKey:`/`causeRef:` ref) inside the dedupe window is
 *      refused with the original's time (the original is already mail or already queued);
 *    · immediate — priority ≥ 1 on the ledger scale (p0(1) · urgent(2) = the CEO's P0·P1) · kind request/decision/alert/
 *      question/consult · an answer to the receiver's own ask: mail stamped `lane:proxy` (receiver route `proxy` → turn · P0);
 *    · batched — kind info at normal priority: appended to the receiver's `proxy-digest` ledger; ONE digest mail row with
 *      every body (and the count) is written when the receiver next starts a turn (eln TUI turn start · `msg list --to`).
 *
 * 세 얼굴: 관측 = debug.log('msg', 'msg.proxy-lane' {to, verdict: immediate|batched|duplicate}) · 인지 = proxyLaneVerdict
 *          (pure, literal tests) · 수복과 인계 = nothing is dropped: batched → a digest mail (all bodies) · a failed digest
 *          append keeps the post as immediate mail · duplicate → the original is already mail/queued.
 */
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { divertedFile, pendingDiverted, takeDiverted, type DivertedEntry } from './diverted-mail.js';

/** Seats that act as the CEO's proxy (their posts are coach notes unless they ride the lane). */
export const PROXY_SEATS: readonly string[] = ['CLAUDE-OP'];
/** Canonical kinds that ride the proxy lane as real mail. */
export const PROXY_LANE_KINDS: readonly string[] = ['request', 'decision', 'info', 'consult', 'question', 'alert'];
/** The structured ref the gate stamps on a lane post (the receiver routes on it ⊕ the sender seat). */
export const PROXY_LANE_REF = 'lane:proxy';
/** Kinds that always reach the receiver at once (a turn) — whatever their priority. */
export const PROXY_LANE_IMMEDIATE_KINDS: readonly string[] = ['request', 'decision', 'alert', 'question', 'consult'];
/** The ref a proxy digest mail row carries (passive: rides the receiver's next turn, never opens one). */
export const PROXY_DIGEST_REF = 'digest:proxy';
/** The same body to the same receiver inside this window is a duplicate. */
export const PROXY_LANE_DEDUPE_MS = 60 * 60_000;

export const isProxySeat = (seat: string | null | undefined): boolean =>
  typeof seat === 'string' && PROXY_SEATS.includes(seat.trim().toUpperCase());

/** Does this (sender, canonical kind) pair ride the lane? */
export function onProxyLane(from: string, cls: string | null | undefined): boolean {
  return isProxySeat(from) && typeof cls === 'string' && PROXY_LANE_KINDS.includes(cls);
}

/** A receiver-side lane mail: the sender is a proxy seat and the ledger row carries the lane ref. */
export function isProxyLaneMail(m: { readonly fromSeat?: string | null; readonly refs?: readonly string[] | null }): boolean {
  return isProxySeat(m.fromSeat ?? null) && (m.refs ?? []).includes(PROXY_LANE_REF);
}

export interface ProxyLaneEntry { readonly at: number; readonly hash: string; readonly batched?: boolean }

export type ProxyLaneVerdict =
  | { readonly verdict: 'immediate' }
  | { readonly verdict: 'batched' }
  | { readonly verdict: 'duplicate'; readonly firstAt: number };

export function proxyBodyHash(body: string): string {
  return createHash('sha256').update(body.replace(/\s+/gu, ' ').trim()).digest('hex').slice(0, 16);
}

/**
 * The dedupe key of a post: an explicit identity ref the sender declared (`dedupKey:` / `causeRef:`) — the same incident
 * re-posted in other words is still one — else the normalised body.
 */
export function proxyDedupeKey(body: string, refs?: readonly string[] | null): string {
  const key = (refs ?? []).find((r) => /^(?:dedupKey|causeRef):\S/i.test(r));
  return key ? `ref:${createHash('sha256').update(key.trim().toLowerCase()).digest('hex').slice(0, 16)}` : proxyBodyHash(body);
}

/**
 * Importance, not a count: batched = kind info at normal priority (not an answer to the receiver's ask) · everything else
 * on the lane is immediate. `priority` is the ledger scale (urgent 2 · p0 1 · normal 0/absent).
 */
export function proxyLaneBatches(post: { readonly kind: string | null | undefined; readonly priority?: number | null; readonly answer?: boolean }): boolean {
  if (post.answer === true) return false;
  if (typeof post.priority === 'number' && post.priority >= 1) return false;
  const kind = (post.kind ?? '').trim().toLowerCase();
  if (PROXY_LANE_IMMEDIATE_KINDS.includes(kind)) return false;
  return kind === 'info';
}

/** The lane decision from this receiver's lane history: only a duplicate is refused — no count ever folds a post. */
export function proxyLaneVerdict(history: readonly ProxyLaneEntry[], post: { readonly hash: string; readonly batch: boolean }, nowMs: number): ProxyLaneVerdict {
  // An entry stamped later than `nowMs` (a concurrent poster whose clock read came after ours) still counts.
  const dup = history.find((e) => e.hash === post.hash && nowMs - e.at < PROXY_LANE_DEDUPE_MS);
  if (dup) return { verdict: 'duplicate', firstAt: dup.at };
  return post.batch ? { verdict: 'batched' } : { verdict: 'immediate' };
}

export function proxyLaneLine(to: string, v: ProxyLaneVerdict, queued = 1): string {
  if (v.verdict === 'duplicate') return `proxy lane: duplicate of the post to ${to} at ${new Date(v.firstAt).toISOString()} — not sent again (the original is already mail)`;
  if (v.verdict === 'batched') return `proxy lane: batched into next-turn digest (${queued} queued) — ${to} gets one mail with every body when its next turn starts`;
  return `proxy lane: mail to ${to} (immediate)`;
}

/** Lane history file per receiver, next to the diverted ledgers. */
export function proxyLaneFile(root: string, to: string): string {
  return join(root, 'proxy-lane', `${to.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_')}.jsonl`);
}

type LaneLine = ProxyLaneEntry & { readonly token?: string; readonly answer?: boolean } | { readonly cancel: string; readonly at: number } | { readonly commit: string; readonly at: number };

/**
 * A reservation not committed (mail row / digest entry confirmed written) within this window is an abandoned one — the
 * poster died or its store failed without a cancel — and no longer counts for dedupe, so a retry is never refused against a
 * mail that does not exist. Inside the window it still counts (a concurrent identical post is a duplicate in flight).
 */
export const PROXY_LANE_PENDING_MS = 30_000;

/** The receiver's live lane entries inside the larger of the two windows (cancelled reservations and bad lines skipped). */
export function readProxyLane(root: string, to: string, nowMs: number): ProxyLaneEntry[] {
  const file = proxyLaneFile(root, to);
  if (!existsSync(file)) return [];
  const keep = PROXY_LANE_DEDUPE_MS;
  const lines: LaneLine[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { lines.push(JSON.parse(line) as LaneLine); } catch { /* skip a torn line */ }
  }
  const cancelled = new Set(lines.flatMap((l) => ('cancel' in l && typeof l.cancel === 'string' ? [l.cancel] : [])));
  const committed = new Set(lines.flatMap((l) => ('commit' in l && typeof l.commit === 'string' ? [l.commit] : [])));
  const out: ProxyLaneEntry[] = [];
  for (const l of lines) {
    if ('cancel' in l || 'commit' in l) continue;
    if (typeof l.at !== 'number' || typeof l.hash !== 'string' || nowMs - l.at >= keep) continue;
    if (l.token && cancelled.has(l.token)) continue;
    // An uncommitted reservation past the pending window was abandoned (no mail row behind it).
    if (l.token && !committed.has(l.token) && nowMs - l.at >= PROXY_LANE_PENDING_MS) continue;
    out.push({ at: l.at, hash: l.hash, ...(l.batched ? { batched: true } : {}) });
  }
  return out;
}

const LOCK_STALE_MS = 5_000;
const LOCK_TRIES = 100;
const LOCK_WAIT_MS = 20;

/** Hold the receiver's lane lock (O_EXCL file) for `fn`. A lock older than 5 s is a dead holder's and is broken. */
function withLaneLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; i < LOCK_TRIES; i++) {
    try {
      const fd = openSync(lock, 'wx');
      try { writeSync(fd, String(process.pid)); } finally { closeSync(fd); }
      try { return fn(); } finally { try { unlinkSync(lock); } catch { /* already gone */ } }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) { unlinkSync(lock); continue; } } catch { continue; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_WAIT_MS);
    }
  }
  throw new Error('proxy lane: lock busy');
}

/**
 * Judge ⊕ reserve one dedupe slot atomically (read, verdict and append under the receiver's lock — two concurrent
 * identical posts cannot both pass the dedupe). A passing post gets a token; `cancelProxyLane` releases it when
 * the mail row is not written after all (a failed store), so a retry is not refused as its own duplicate.
 */
export function reserveProxyLane(root: string, to: string, post: { readonly hash: string; readonly batch: boolean }, nowMs: number): { verdict: ProxyLaneVerdict; token?: string } {
  const file = proxyLaneFile(root, to);
  return withLaneLock(file, () => {
    const verdict = proxyLaneVerdict(readProxyLane(root, to, nowMs), post, nowMs);
    if (verdict.verdict === 'duplicate') return { verdict };
    const token = randomBytes(8).toString('hex');
    appendFileSync(file, `${JSON.stringify({ at: nowMs, hash: post.hash, ...(post.batch ? { batched: true } : {}), token })}\n`);
    return { verdict, token };
  });
}

/** Confirm a reservation: its mail row / digest entry is written (from now on it counts for dedupe for the full window). */
export function commitProxyLane(root: string, to: string, token: string, nowMs: number = Date.now()): void {
  const file = proxyLaneFile(root, to);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ commit: token, at: nowMs })}\n`);
}

/** Release a reservation whose mail row was not written. */
export function cancelProxyLane(root: string, to: string, token: string, nowMs: number = Date.now()): void {
  const file = proxyLaneFile(root, to);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ cancel: token, at: nowMs })}\n`);
}

/** The one digest mail body for the receiver: header with the count and the first time, then every body in order. */
export function proxyDigestBody(entries: readonly DivertedEntry[]): string {
  const n = entries.length;
  const head = `[proxy digest · ${n} info post${n === 1 ? '' : 's'} batched since ${entries[0]!.at.slice(11, 16)}Z · every body below · no reply needed]`;
  const items = entries.map((e, i) => `— ${i + 1}/${n} · ${e.at.slice(11, 16)}Z${e.refs?.length ? ` · refs ${e.refs.join(' ')}` : ''}\n${e.body}`);
  return [head, ...items].join('\n\n');
}

export interface ProxyDigestRow { from: string; to: string; kind: 'info'; body: string; refs: string[]; needsAck: false }

/**
 * PROXY-LANE-P0-EXEMPT — the receiver starts a turn: write the queued proxy info posts as ONE mail row per sender (every
 * body · the count) and advance the ledger only after the row is written (a failed write keeps every entry for the next
 * turn). Under the digest file's lock, so two flushers (TUI turn start ⊕ `msg list`) cannot write it twice.
 * Returns the number of posts delivered.
 */
export function flushProxyDigest(post: (row: ProxyDigestRow) => unknown, seat: string, root: string, log?: (event: string, data: Record<string, unknown>) => void): number {
  const file = divertedFile('proxy-digest', seat, root);
  if (!existsSync(file)) return 0;
  return withLaneLock(file, () => {
    const pending = pendingDiverted('proxy-digest', seat, root);
    if (pending.length === 0) return 0;
    const bySender = new Map<string, DivertedEntry[]>();
    for (const e of pending) bySender.set(e.from, [...(bySender.get(e.from) ?? []), e]);
    for (const [from, entries] of bySender) post({ from, to: seat, kind: 'info', body: proxyDigestBody(entries), refs: [PROXY_DIGEST_REF], needsAck: false });
    // Only the entries just written — a post appended meanwhile (senders do not take this lock) waits for the next flush.
    let k = 0;
    const taken = takeDiverted('proxy-digest', seat, () => k++ < pending.length, root).length;
    try { (log ?? ((event, data) => debug.log('msg', event, data)))('msg.proxy-lane.digest', { to: seat, posts: taken, rows: bySender.size }); } catch { /* fail-open */ }
    return taken;
  });
}
