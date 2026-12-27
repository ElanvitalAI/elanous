// REMOTE-SEAT-MAIL-HQ (0.4.4 P0 · 12-03 gcp3 UX pilot FAIL) — the remote side: a seat/hand TUI on another host keeps HQ as its
// one mail ledger.
//
// S: the TUI's seat mail (arrival watcher · receipts · acks · REPL MsgPost · context-bus wake) opened THIS host's stores.
// C: HQ mail never reached a remote seat and its replies sat in the remote ledger (gcp3 #172–#180 · HQ #283641 unread).
// A: a remote seat (the wrapper mark ELANOUS_HQ_ELN — a fact on disk in the seat folder, no host list) gets one HqMailClient:
//    · inbox = the HQ nexus stream (`/hq/mail/stream` · kit/remote-hand/hq-mail-stream): HQ's bell pushes the same read a local
//      TUI makes; the watcher reads the last frame from memory (its 15 s safety tick costs no network).
//    · writes (receipts · acks · posts) = the ssh door (hq-ledger callHqTool), receipts batched per writeBatchMs.
//    · HQ unreachable = writes wait in a local OUTBOX (never this host's ledger — no split brain), a banner says so, and the
//      outbox replays to HQ the moment HQ answers again (stream reconnect or a door read). Stream down but ssh up = one door
//      read per offlineReadSeconds (the degraded path, not a poll of the healthy one).
//
// 세 얼굴: 관측 = debug `remote-hand.mail` (stream-open · inbox · stream-lost · offline · online · outbox-queued · replayed) ⊕ the
//          header banner · 판단 근거 = ELANOUS_HQ_ELN ⊕ hq-mail.yaml ⊕ the HQ lease holder · 수복과 인계 = outbox ⊕ replay; a write
//          HQ refused (bad args) is logged and dropped, never retried forever.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SeatMailMessageRead, SeatReceiptWriter } from '../../tui/seat-message-receipts.js';
import { liveHqMailPolicy, FALLBACK_HQ_MAIL_POLICY, type HqMailPolicy } from './hq-mail-policy.js';
import { HQ_SEAT_MAIL_READ, HQ_SEAT_MAIL_RECEIPTS, HqLedgerIndeterminate, HqLedgerUnreachable } from './hq-ledger.js';
import type { SeatMailOp } from './hq-tool-door.js';
import { hostPath, hostPathAbsolute } from '../../worker/host-layout.js';

/** One queued write. `post`/`ack` = a ledger tool call (msg_post · msg_ack args) · `op` = a receipt batch item. */
export type OutboxItem =
  | { readonly kind: 'op'; readonly op: SeatMailOp; readonly at: number }
  | { readonly kind: 'tool'; readonly tool: 'msg_post' | 'msg_ack'; readonly args: Record<string, unknown>; readonly at: number };

export interface OutboxStore {
  list(): OutboxItem[];
  append(items: readonly OutboxItem[]): void;
  /** Replace the whole outbox (after a partial replay). */
  replace(items: readonly OutboxItem[]): void;
}

/** A jsonl file (one item per line · atomic rewrite). A damaged line is dropped with the rest kept. */
export function fileOutbox(path: string): OutboxStore {
  const list = (): OutboxItem[] => {
    let text = '';
    try { text = readFileSync(path, 'utf8'); } catch { return []; }
    const out: OutboxItem[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line) as OutboxItem); } catch { /* damaged line */ }
    }
    return out;
  };
  return {
    list,
    append(items) {
      if (items.length === 0) return;
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, items.map((i) => `${JSON.stringify(i)}\n`).join(''));
    },
    replace(items) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, items.map((i) => `${JSON.stringify(i)}\n`).join(''));
      renameSync(`${path}.tmp`, path);
    },
  };
}

export type HqMailLink = 'connecting' | 'online' | 'offline';

export interface HqMailStatus {
  readonly link: HqMailLink;
  /** The stream is open (bell-driven); false while online = the door-read degraded path. */
  readonly streaming: boolean;
  readonly queued: number;
  readonly queuedPosts: number;
  readonly offlineSince: number | null;
  readonly unread: number | null;
}

export interface HqMailClient {
  start(): void;
  stop(): void;
  /** The watcher's message source: the last HQ inbox, rows above `afterId`. Throws until HQ answered once. */
  read(afterId: number): SeatMailMessageRead;
  /** Receipts · acks → HQ (batched) · outbox when HQ is away. */
  readonly receipts: SeatReceiptWriter;
  /** Called after every new HQ inbox → unsubscribe. */
  onInbox(listener: () => void): () => void;
  /** Context-bus items addressed to this seat's spaces (HQ stream `bus` frames) → unsubscribe. */
  onBus(listener: (items: unknown[]) => void): () => void;
  /** A ledger tool write (MsgPost · MsgAck) that could not reach HQ → queued for replay. Returns the outbox size. */
  queueTool(tool: 'msg_post' | 'msg_ack', args: Record<string, unknown>): number;
  status(): HqMailStatus;
  /** The header banner, or null when all is well. */
  bannerLine(): string | null;
  /** Replay the outbox now (tests · the reconnect path). Resolves to how many items HQ took. */
  flushOutbox(): Promise<number>;
}

export interface HqMailClientDeps {
  readonly seat: string;
  /** HQ nexus base URL (`https://<holder>.<tailnet>:<port>`) or null (no tailnet gate → door reads only). `attempt` counts failures. */
  readonly resolveBase: (attempt: number) => Promise<string | null>;
  /** One ssh-door ledger call (hq-ledger callHqTool over the wrapper). */
  readonly door: (runtimeId: string, args: unknown) => Promise<unknown>;
  readonly outbox: OutboxStore;
  readonly policy?: () => HqMailPolicy;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly schedule?: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void };
  readonly log?: (event: string, data: Record<string, unknown>, level?: 'debug' | 'info' | 'warn') => void;
}

/** Parse complete SSE events out of `buffer` (pure) → events and the unparsed tail. A comment-only block is a keepalive. */
export function parseSseBlocks(buffer: string): { events: Array<{ event: string; data: string }>; rest: string } {
  const events: Array<{ event: string; data: string }> = [];
  let text = buffer.replace(/\r\n/g, '\n');
  let at: number;
  while ((at = text.indexOf('\n\n')) >= 0) {
    const block = text.slice(0, at);
    text = text.slice(at + 2);
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length > 0) events.push({ event, data: data.join('\n') });
  }
  return { events, rest: text };
}

const isUnreachable = (e: unknown): boolean => e instanceof HqLedgerUnreachable || (e instanceof Error && e.name === 'HqLedgerUnreachable');
const isIndeterminate = (e: unknown): boolean => e instanceof HqLedgerIndeterminate || (e instanceof Error && e.name === 'HqLedgerIndeterminate');

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function createHqMailClient(deps: HqMailClientDeps): HqMailClient {
  const policy = deps.policy ?? (() => FALLBACK_HQ_MAIL_POLICY);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const sched = deps.schedule ?? {
    set: (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t; },
    clear: (h: unknown) => clearTimeout(h as Parameters<typeof clearTimeout>[0]),
  };
  const sleep = deps.sleep ?? ((ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const t = setTimeout(() => { signal.removeEventListener('abort', done); resolve(); }, ms);
    (t as { unref?: () => void }).unref?.();
    const done = (): void => { clearTimeout(t); resolve(); };
    signal.addEventListener('abort', done, { once: true });
  }));
  const seat = deps.seat.trim().toUpperCase();
  let snapshot: SeatMailMessageRead | null = null;
  let link: HqMailLink = 'connecting';
  let streaming = false;
  let offlineSince: number | null = null;
  let lastDoorRead = 0;
  let stopped = true;
  let loop: AbortController | null = null;
  let pending: SeatMailOp[] = [];
  let batchTimer: unknown = null;
  let flushing: Promise<number> | null = null;
  const inboxListeners = new Set<() => void>();
  const busListeners = new Set<(items: unknown[]) => void>();

  const outboxCount = (): { all: number; posts: number } => {
    try { const items = deps.outbox.list(); return { all: items.length, posts: items.filter((i) => i.kind === 'tool' && i.tool === 'msg_post').length }; }
    catch { return { all: 0, posts: 0 }; }
  };
  const setInbox = (read: SeatMailMessageRead, via: 'stream' | 'door'): void => {
    if (!read || !Array.isArray(read.messages)) return;
    snapshot = { ...read, seat };
    log('inbox', { seat, via, unread: read.unreadTotal ?? read.messages.length, latestId: read.latestId ?? null });
    for (const fn of [...inboxListeners]) { try { fn(); } catch { /* a listener never breaks the client */ } }
  };
  const goOnline = (via: 'stream' | 'door'): void => {
    const was = link;
    link = 'online';
    if (was !== 'online') {
      log('online', { seat, via, offlineMs: offlineSince === null ? 0 : now() - offlineSince }, 'info');
      offlineSince = null;
    }
    if (outboxCount().all > 0) void flushOutbox();
  };
  const goOffline = (why: string): void => {
    if (link !== 'offline') {
      offlineSince = now();
      log('offline', { seat, why: why.slice(0, 200) }, 'warn');
    }
    link = 'offline';
  };

  // ── writes ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const capOutbox = (items: OutboxItem[]): OutboxItem[] => {
    const max = policy().outboxMaxItems;
    if (items.length <= max) return items;
    // Drop the oldest receipt ops first; posts/acks stay (they are the seat's words).
    let over = items.length - max;
    const kept = items.filter((i) => { if (over > 0 && i.kind === 'op') { over -= 1; return false; } return true; });
    log('outbox-capped', { seat, dropped: items.length - kept.length }, 'warn');
    return kept;
  };
  const toOutbox = (items: OutboxItem[]): void => {
    try {
      const all = capOutbox([...deps.outbox.list(), ...items]);
      if (all.length === deps.outbox.list().length + items.length) deps.outbox.append(items); else deps.outbox.replace(all);
      log('outbox-queued', { seat, added: items.length, total: all.length }, 'info');
    } catch (error) { log('outbox-write-failed', { seat, error: String(error).slice(0, 200) }, 'warn'); }
  };
  const sendBatch = async (): Promise<void> => {
    batchTimer = null;
    const ops = pending;
    pending = [];
    if (ops.length === 0) return;
    if (link === 'offline' && outboxCount().all > 0) { toOutbox(ops.map((op) => ({ kind: 'op', op, at: now() }))); return; } // keep order behind the queue
    try {
      await deps.door(HQ_SEAT_MAIL_RECEIPTS, { ops });
      goOnline('door');
    } catch (error) {
      if (isUnreachable(error) || isIndeterminate(error)) {
        goOffline(String(error));
        toOutbox(ops.map((op) => ({ kind: 'op', op, at: now() })));
      } else log('receipts-refused', { seat, count: ops.length, error: String(error).slice(0, 200) }, 'warn');
    }
  };
  const enqueue = (op: SeatMailOp): void => {
    pending.push(op);
    if (batchTimer === null) batchTimer = sched.set(() => { void sendBatch(); }, policy().writeBatchMs);
  };
  const receipts: SeatReceiptWriter = {
    record: (i) => enqueue({ op: 'record', messageId: i.messageId, recipient: i.recipient, state: i.state, queueItemId: i.queueItemId }),
    recordStarted: (i) => enqueue({ op: 'started', messageId: i.messageId, recipient: i.recipient, eventId: i.eventId ?? null }),
    recordDone: (i) => enqueue({ op: 'done', messageId: i.messageId, recipient: i.recipient }),
    ack: (i) => enqueue({ op: 'ack', messageId: i.messageId, recipient: i.recipient }),
  };

  /** Replay in order: consecutive receipt ops go as one batch; a tool write goes alone. Stops at the first unreachable. */
  const replay = async (): Promise<number> => {
    let items: OutboxItem[];
    try { items = deps.outbox.list(); } catch { return 0; }
    if (items.length === 0) return 0;
    let taken = 0;
    let i = 0;
    try {
      while (i < items.length) {
        const item = items[i]!;
        if (item.kind === 'op') {
          let j = i;
          const ops: SeatMailOp[] = [];
          while (j < items.length && items[j]!.kind === 'op' && ops.length < 200) { ops.push((items[j] as Extract<OutboxItem, { kind: 'op' }>).op); j += 1; }
          await deps.door(HQ_SEAT_MAIL_RECEIPTS, { ops });
          taken += j - i; i = j;
        } else {
          try { await deps.door(item.tool, item.args); }
          catch (error) {
            if (isUnreachable(error)) throw error;
            // Indeterminate: the door keeps the request id — the same args again returns HQ's first result (no double post).
            if (isIndeterminate(error)) throw error;
            log('replay-refused', { seat, tool: item.tool, error: String(error).slice(0, 200) }, 'warn'); // HQ said no: drop, never loop
          }
          taken += 1; i += 1;
        }
      }
    } catch (error) {
      goOffline(String(error));
    } finally {
      try { deps.outbox.replace(items.slice(i)); } catch (error) { log('outbox-write-failed', { seat, error: String(error).slice(0, 200) }, 'warn'); }
    }
    if (taken > 0) log('replayed', { seat, taken, left: items.length - i }, 'info');
    return taken;
  };
  const flushOutbox = (): Promise<number> => {
    if (flushing) return flushing;
    flushing = replay().finally(() => { flushing = null; });
    return flushing;
  };

  // ── reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const doorRead = async (): Promise<void> => {
    lastDoorRead = now();
    try {
      const read = await deps.door(HQ_SEAT_MAIL_READ, { afterId: 0 }) as SeatMailMessageRead;
      setInbox(read, 'door');
      goOnline('door');
    } catch (error) {
      if (isUnreachable(error) || isIndeterminate(error)) goOffline(String(error));
      else log('door-read-refused', { seat, error: String(error).slice(0, 200) }, 'warn');
    }
  };

  /** One stream session: resolves when it ends. `true` = it delivered at least one inbox frame. */
  const streamOnce = async (base: string, signal: AbortSignal): Promise<boolean> => {
    const p = policy();
    const ctrl = new AbortController();
    const onAbort = (): void => ctrl.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    let silence: unknown = null;
    const arm = (ms: number): void => { if (silence !== null) sched.clear(silence); silence = sched.set(() => ctrl.abort(), ms); };
    let delivered = false;
    // A healthy SSE connection can outlive an HQ move indefinitely. Re-resolve the
    // source periodically even when keepalives keep arriving from the old gate.
    let refresh: unknown = null;
    const checkBase = (): void => {
      refresh = sched.set(() => {
        void deps.resolveBase(0).then(next => {
          if (ctrl.signal.aborted) return;
          if (next && next !== base) ctrl.abort();
          else checkBase();
        }, () => { if (!ctrl.signal.aborted) checkBase(); });
      }, p.keepaliveMs);
    };
    checkBase();
    try {
      const url = new URL('/hq/mail/stream', base);
      url.searchParams.set('seat', seat);
      arm(p.connectTimeoutMs);
      const res = await (deps.fetch ?? fetch)(url, { signal: ctrl.signal, headers: { accept: 'text/event-stream' } });
      if (!res.ok || !res.body) { log('stream-refused', { seat, status: res.status }, 'info'); return false; }
      streaming = true;
      log('stream-open', { seat, base }, 'info');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      arm(p.silenceMs);
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        arm(p.silenceMs);
        buffer += decoder.decode(chunk.value, { stream: true });
        if (buffer.length > 8_000_000) throw new Error('stream frame too large');
        const parsed = parseSseBlocks(buffer);
        buffer = parsed.rest;
        for (const ev of parsed.events) {
          let data: unknown;
          try { data = JSON.parse(ev.data); } catch { continue; }
          if (ev.event === 'inbox') { setInbox(data as SeatMailMessageRead, 'stream'); delivered = true; goOnline('stream'); }
          else if (ev.event === 'bus' && Array.isArray(data)) { for (const fn of [...busListeners]) { try { fn(data); } catch { /* fail-soft */ } } }
          else if (ev.event === 'error') log('stream-error-frame', { seat, data: JSON.stringify(data).slice(0, 200) }, 'warn');
        }
      }
    } catch (error) {
      if (!signal.aborted) log('stream-lost', { seat, error: String(error).slice(0, 200) }, 'info');
    } finally {
      streaming = false;
      if (silence !== null) sched.clear(silence);
      if (refresh !== null) sched.clear(refresh);
      ctrl.abort();
      signal.removeEventListener('abort', onAbort);
    }
    return delivered;
  };

  const run = async (signal: AbortSignal): Promise<void> => {
    let attempt = 0;
    let backoff = policy().reconnectInitialMs;
    while (!signal.aborted) {
      let base: string | null = null;
      try { base = await deps.resolveBase(attempt); } catch { base = null; }
      if (signal.aborted) return;
      const delivered = base ? await streamOnce(base, signal) : false;
      if (signal.aborted) return;
      if (delivered) { attempt = 0; backoff = policy().reconnectInitialMs; } else attempt += 1;
      // Stream gone (or none): the degraded path — one ssh door read per offlineReadSeconds (also how HQ's return is noticed).
      if (snapshot === null || now() - lastDoorRead >= policy().offlineReadMs) await doorRead();
      if (signal.aborted) return;
      await sleep(base ? backoff : policy().offlineReadMs, signal);
      backoff = Math.min(backoff * 2, policy().reconnectMaxMs);
    }
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      loop = new AbortController();
      void run(loop.signal).catch((error) => log('loop-failed', { seat, error: String(error).slice(0, 200) }, 'warn'));
    },
    stop() {
      stopped = true;
      loop?.abort();
      loop = null;
      if (batchTimer !== null) { sched.clear(batchTimer); batchTimer = null; }
      // Unsent receipts are not lost: they wait in the outbox for the next process.
      if (pending.length > 0) { toOutbox(pending.map((op) => ({ kind: 'op', op, at: now() }))); pending = []; }
    },
    read(afterId) {
      if (snapshot === null) throw new Error(`HQ inbox for ${seat} not received yet (${link}) — this host's ledger is not read`);
      return { ...snapshot, messages: snapshot.messages.filter((m) => m.id > afterId) };
    },
    receipts,
    onInbox(listener) { inboxListeners.add(listener); return () => { inboxListeners.delete(listener); }; },
    onBus(listener) { busListeners.add(listener); return () => { busListeners.delete(listener); }; },
    queueTool(tool, args) {
      toOutbox([{ kind: 'tool', tool, args, at: now() }]);
      if (link !== 'offline') goOffline(`${tool} could not reach HQ`);
      return outboxCount().all;
    },
    status() {
      const q = outboxCount();
      return { link, streaming, queued: q.all, queuedPosts: q.posts, offlineSince,
        unread: snapshot ? (snapshot.actionableTotal ?? snapshot.unreadTotal ?? snapshot.messages.length) : null };
    },
    bannerLine() {
      const q = outboxCount();
      if (link === 'offline') {
        return `⚠ HQ mail offline${offlineSince !== null ? ` since ${hhmm(offlineSince)}` : ''} · ${q.all} queued${q.posts > 0 ? ` (${q.posts} posts)` : ''} · replays to HQ on reconnect · nothing is written to this host's ledger`;
      }
      if (link === 'connecting') return 'HQ mail connecting…';
      if (q.all > 0) return `HQ mail replaying ${q.all} queued`;
      return null;
    },
    flushOutbox,
  };
}

// ── live wiring ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** The facts the hand door wrote into the wrapper (pure): its tailnet gate domain and the HQ that made the hand. */
export function wrapperFacts(text: string): { gateDomain: string | null; madeBy: string | null } {
  const domain = /^GATE_DOMAIN=(\S+)$/m.exec(text)?.[1] ?? null;
  const madeBy = /else printf '%s' ([A-Za-z0-9._-]+); fi/.exec(text)?.[1] ?? null;
  return { gateDomain: domain && DOMAIN.test(domain) ? domain : null, madeBy: madeBy && HOST.test(madeBy) ? madeBy : null };
}

function normalizeGateUrl(raw: string | undefined | null): string | null {
  const s = raw?.trim();
  if (!s || /[\r\n]/.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? s.replace(/\/+$/, '') : null;
  } catch { return null; }
}

/**
 * The HQ nexus base for this hand (async · never blocks the TUI): ledger `hqGateUrl` → ELANOUS_HQ_GATE_URL →
 * `https://<holder>.<gate domain>:<port>`, holder = the lease holder (`eln hq lease status --json` / `~/.elanous-hq-holder` / maker).
 */
export function liveHqMailBase(hqEln: string, env: NodeJS.ProcessEnv = process.env): (attempt: number) => Promise<string | null> {
  return async (_attempt) => {
    const fs = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const { homedir } = require('node:os') as typeof import('node:os');
    const home = env.HOME?.trim() || homedir();
    const info = await askLeaseInfo(join(home, '.local', 'share', 'elanous', 'bin', 'eln'), home);
    const cachedGateUrl = (() => {
      try { return normalizeGateUrl(fs.readFileSync(hostPathAbsolute(hostPath('hq', { id: 'gate-url' }), home), 'utf8').split('\n')[0]); }
      catch { return null; }
    })();
    const ledgerGateUrl = info.hqGateUrl ?? cachedGateUrl;
    if (ledgerGateUrl) return ledgerGateUrl;
    const override = normalizeGateUrl(env.ELANOUS_HQ_GATE_URL);
    if (override) return override;
    let facts: ReturnType<typeof wrapperFacts>;
    try { facts = wrapperFacts(fs.readFileSync(hqEln, 'utf8')); } catch { return null; }
    if (!facts.gateDomain) return null;
    let holder: string | null = info.holder;
    if (!holder) { try { const h = fs.readFileSync(hostPathAbsolute(hostPath('hq', { id: 'holder' }), home), 'utf8').split('\n')[0]!.trim(); if (HOST.test(h)) holder = h; } catch { /* none */ } }
    holder ??= facts.madeBy;
    if (!holder) return null;
    const { DEFAULT_NEXUS_HTTP_PORT } = require('../../nexus/default-port.js') as typeof import('../../nexus/default-port.js');
    return `https://${holder}.${facts.gateDomain}:${DEFAULT_NEXUS_HTTP_PORT}`;
  };
}

// All clients in this process share an ask and retry window for the same host cache.
type LeaseInfo = { holder: string | null; hqGateUrl: string | null };
type LeaseState = { pending?: Promise<LeaseInfo>; retryAt: number; delay: number };
const leases = new Map<string, LeaseState>();

export function askLeaseHolder(realEln: string, home: string, now = Date.now): Promise<string | null> {
  return askLeaseInfo(realEln, home, now).then((r) => r.holder);
}

export function askLeaseInfo(realEln: string, home: string, now = Date.now): Promise<LeaseInfo> {
  const cache = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home);
  const gateCache = hostPathAbsolute(hostPath('hq', { id: 'gate-url' }), home);
  const readGateCache = (): string | null => {
    try { return normalizeGateUrl(readFileSync(gateCache, 'utf8').split('\n')[0]); } catch { return null; }
  };
  const state: LeaseState = leases.get(cache) ?? { retryAt: 0, delay: 0 };
  leases.set(cache, state);
  if (state.pending) return state.pending;
  const policy = liveHqMailPolicy();
  try {
    const age = now() - Math.floor(statSync(cache).mtimeMs);
    if (age >= 0 && age < policy.holderTtlSeconds * 1000) {
      const holder = readFileSync(cache, 'utf8').trim();
      if (HOST.test(holder)) return Promise.resolve({ holder, hqGateUrl: readGateCache() });
    }
  } catch { /* cold cache */ }
  const startedAt = now();
  if (startedAt < state.retryAt) return Promise.resolve({ holder: null, hqGateUrl: null });
  state.pending = spawnLeaseAsk(realEln, home).then((info) => {
    const holder = info?.holder ?? null;
    const hqGateUrl = info?.hqGateUrl ?? null;
    const min = policy.holderAskMinMs;
    state.delay = holder ? 0 : Math.min(policy.reconnectMaxMs, state.delay ? state.delay * 2 : min);
    state.retryAt = now() + (state.delay || min);
    if (info && holder) {
      try {
        mkdirSync(dirname(cache), { recursive: true });
        const tmp = cache + '.tmp.' + crypto.randomUUID();
        writeFileSync(tmp, holder + '\n', { flag: 'wx' });
        // A wrapper can publish while this ask is in flight. Prefer its newer answer.
        let keepOurPublish = false;
        try {
          const published = statSync(cache, { throwIfNoEntry: false });
          if (!published || Math.floor(published.mtimeMs) < startedAt || Math.floor(published.mtimeMs) > now()) {
            renameSync(tmp, cache);
            keepOurPublish = true;
          }
        } finally { rmSync(tmp, { force: true }); }
        if (keepOurPublish) {
          if (hqGateUrl) {
            mkdirSync(dirname(gateCache), { recursive: true });
            const gtmp = gateCache + '.tmp.' + crypto.randomUUID();
            writeFileSync(gtmp, hqGateUrl + '\n', { flag: 'wx' });
            try { renameSync(gtmp, gateCache); } finally { rmSync(gtmp, { force: true }); }
          } else {
            rmSync(gateCache, { force: true });
          }
        }
      } catch { /* the answer remains usable when the cache is read-only */ }
    }
    return { holder, hqGateUrl };
  }).finally(() => { delete state.pending; });
  return state.pending;
}

function spawnLeaseAsk(realEln: string, home: string): Promise<LeaseInfo | null> {
  return new Promise((resolve) => {
    const { spawn } = require('node:child_process') as typeof import('node:child_process');
    let out = '';
    let done = false;
    const finish = (v: LeaseInfo | null): void => { if (!done) { done = true; resolve(v); } };
    try {
      const child = spawn(realEln, ['hq', 'lease', 'status', '--json'], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HOME: home, ELANOUS_HQ_FORWARDED: '1' } });
      // Source: the wrapper's own holder lookup is one arbiter call (ssh ConnectTimeout 8 s) — 20 s bounds it with room.
      const t = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } finish(null); }, 20_000);
      (t as { unref?: () => void }).unref?.();
      child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
      child.once('error', () => { clearTimeout(t); finish(null); });
      child.once('close', code => {
        clearTimeout(t);
        if (code !== 0) return finish(null);
        try {
          const j = JSON.parse(out) as { ok?: boolean; record?: { holder?: string; hqGateUrl?: string }; expired?: boolean };
          if (!j.ok || j.expired === true) return finish(null);
          const h = j.record?.holder ?? null;
          const holder = h && HOST.test(h) ? h : null;
          const hqGateUrl = normalizeGateUrl(j.record?.hqGateUrl);
          finish(holder ? { holder, hqGateUrl } : null);
        } catch { finish(null); }
      });
    } catch { finish(null); }
  });
}

let active: HqMailClient | null = null;
/** The process's one client (set by the TUI boot) — the REPL mail bridge queues an unreachable post into it. */
export function activeHqMailClient(): HqMailClient | null { return active; }
export function setActiveHqMailClient(client: HqMailClient | null): void { active = client; }

/** Build the live client for a remote seat (wrapper `hqEln`) — callers start() it. */
export function liveHqMailClient(seat: string, hqEln: string): HqMailClient {
  const { callHqTool } = require('./hq-ledger.js') as typeof import('./hq-ledger.js');
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const { join } = require('node:path') as typeof import('node:path');
  return createHqMailClient({
    seat,
    resolveBase: liveHqMailBase(hqEln),
    door: (runtimeId, args) => callHqTool(hqEln, runtimeId, args, { surface: 'tui' }),
    outbox: fileOutbox(join(effectiveInstanceRoot(), 'remote-hand', 'hq-mail-outbox', `${seat.toUpperCase()}.jsonl`)),
    policy: () => liveHqMailPolicy(),
    log: (event, data, level = 'debug') => {
      try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('remote-hand.mail', event, data, { level }); } catch { /* fail-soft */ }
    },
  });
}
