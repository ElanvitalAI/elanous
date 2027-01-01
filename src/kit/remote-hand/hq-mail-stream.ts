// REMOTE-SEAT-MAIL-HQ (0.4.4 P0 · 12-03 gcp3 UX pilot FAIL) — the HQ side: `GET /hq/mail/stream?seat=<SEAT>` on the HQ nexus.
//
// S: a remote seat/hand TUI (gcp3 · mbp · minih · aws) read mail arrival from its OWN host's ledger (src/tui/seat-mail-arrival ·
//    seat-message-receipts · the local seat bell) and wrote receipts/acks there; the hand wrapper only forwards CLI words.
// C: HQ mail never woke a remote seat (OP→HAND-33 #283641 unread) and the UX pilot on gcp3 was rolled back.
// A: nexus (one resident daemon on HQ, already on the tailnet for `/hq/q`) streams the seat's inbox: one `inbox` frame on
//    connect, another each time the HQ seat bell rings (msg post · relay · ack · receipt) — no polling on either side. The
//    frame is the SAME read a local TUI does (readSeatMailMessagesForSeat). The seat's context-bus items ride the same
//    stream (`bus` frames). Writes never go here — receipts · acks · posts take the ssh door (kit/remote-hand/hq-ledger).
//
// 세 얼굴: 관측 = debug `remote-hand.mail-stream` (open · close · frame · read-failed) ⊕ `/hq/mail/stream/stats` ·
//          판단 근거 = hq-mail.yaml (keepalive · debounce) ⊕ the HQ seat bell · 수복과 인계 = a read failure sends an `error`
//          frame (the client keeps its last inbox and shows the banner) · nexus down → the client's ssh door read.
import type { SeatMailMessageRead } from '../../tui/seat-message-receipts.js';
import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { liveHqMailPolicy, type HqMailPolicy } from './hq-mail-policy.js';

const presencePath = (root: string): string => join(root, 'hq-mail-stream-presence.json');

/** Shared with CLI readers. Expiry bounds stale evidence after an unclean nexus shutdown. */
export function readHqMailStreamHeartbeats(root: string, now: number): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  try {
    const rows = JSON.parse(readFileSync(presencePath(root), 'utf8')) as Record<string, unknown>;
    const { silenceMs } = liveHqMailPolicy();
    for (const [seat, at] of Object.entries(rows)) {
      if (SEAT.test(seat) && typeof at === 'number' && at <= now && now - at < silenceMs) out.set(seat, at);
    }
  } catch { /* absent or unreadable presence contributes no evidence */ }
  return out;
}

export const HQ_MAIL_STREAM_PATH = '/hq/mail/stream';
export const HQ_MAIL_STREAM_STATS_PATH = '/hq/mail/stream/stats';

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/;

export interface HqMailStreamDeps {
  /** The seat's inbox on HQ (the local TUI's own read). Throws = an `error` frame. */
  readonly read: (seat: string) => SeatMailMessageRead;
  /** Subscribe to the HQ seat bell of `seat` (⊕ the ALL bell) → unsubscribe. */
  readonly watchBell: (seat: string, onRing: () => void) => () => void;
  /** Subscribe to the context-bus items this seat reads → unsubscribe. Absent = no bus frames. */
  readonly watchBus?: (seat: string, onItems: (items: unknown[]) => void) => () => void;
  readonly policy: () => HqMailPolicy;
  readonly presence?: { root: string; now?: () => number; authorize: (seat: string) => boolean; write?: (path: string, text: string) => Promise<void> };
  readonly schedule?: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void; every: (fn: () => void, ms: number) => unknown; cancel: (h: unknown) => void };
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export interface HqMailStreamServer {
  handle(req: Request): Response;
  stats(): { open: number; opened: number; frames: number; readFailures: number };
  /** The presence written down so far is on the disk. */
  presenceWritten(): Promise<void>;
}

/** Said in the log from here on. Source: nexus.loop names a stall from one second. */
const SLOW_WRITE_MS = 1_000; // not-policy: only decides whether a line is written
async function writeAside(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`; // one writer at a time in this process
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, path);
}

const encoder = new TextEncoder();

/** One SSE frame (pure). `data` is one JSON line — no newline can split it. */
export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createHqMailStreamServer(deps: HqMailStreamDeps): HqMailStreamServer {
  const log = deps.log ?? (() => {});
  const sched = deps.schedule ?? {
    set: (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t; },
    clear: (h: unknown) => clearTimeout(h as Parameters<typeof clearTimeout>[0]),
    // A per-connection keepalive (lives and dies with one stream) — a re-armed timeout, not a resident scheduler.
    every: (fn: () => void, ms: number) => {
      const handle: { t?: ReturnType<typeof setTimeout>; off?: boolean } = {};
      const tick = (): void => { if (handle.off) return; fn(); handle.t = setTimeout(tick, ms); (handle.t as { unref?: () => void }).unref?.(); };
      handle.t = setTimeout(tick, ms); (handle.t as { unref?: () => void }).unref?.();
      return handle;
    },
    cancel: (h: unknown) => { const handle = h as { t?: ReturnType<typeof setTimeout>; off?: boolean }; handle.off = true; if (handle.t) clearTimeout(handle.t); },
  };
  const counters = { open: 0, opened: 0, frames: 0, readFailures: 0 };

  const connections = new Map<string, { count: number; at: number }>();
  // MAIL-STREAM-WRITES-ASIDE — the server never waits for the disk here (12-29 and 12-30: one rename held every phone, page and terminal for up to 3.4 s).
  // One write at a time; whatever changed meanwhile goes into the next one, so the last state always lands last.
  let writing: Promise<void> | null = null, changed = false;
  const publishPresence = (): void => {
    const presence = deps.presence;
    if (!presence) return;
    changed = true;
    writing ??= Promise.resolve().then(async () => {
      while (changed) {
        changed = false;
        const began = performance.now();
        try { await (presence.write ?? writeAside)(presencePath(presence.root), JSON.stringify(Object.fromEntries([...connections].map(([seat, row]) => [seat, row.at]))) + '\n'); }
        catch (error) { log('presence-write-failed', { error: String(error) }); }
        const ms = Math.round(performance.now() - began);
        if (ms >= SLOW_WRITE_MS) log('presence-write-slow', { ms });
      }
      writing = null; // in the same step as the last look at `changed`: nothing falls between
    });
  };

  const handle = (req: Request): Response => {
    if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
    const url = new URL(req.url);
    const seat = (url.searchParams.get('seat') ?? '').trim().toUpperCase();
    if (!SEAT.test(seat)) return Response.json({ error: 'seat required (A-Z0-9_-)' }, { status: 400 });
    if (req.signal.aborted) return Response.json({ error: 'request aborted' }, { status: 400 });
    const presence = deps.presence;
    if (presence && !presence.authorize(seat)) return Response.json({ error: 'seat not authorized' }, { status: 403 });
    const policy = deps.policy();
    const now = presence?.now ?? Date.now;
    let registered = false;
    let closed = false;
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let debounce: unknown = null;
    let keepalive: unknown = null;
    const stops: Array<() => void> = [];
    const send = (chunk: string): void => {
      if (closed || !controller) return;
      try { controller.enqueue(encoder.encode(chunk)); } catch { close('enqueue-failed'); }
    };
    const pushInbox = (): void => {
      debounce = null;
      if (closed) return;
      try {
        const read = deps.read(seat);
        counters.frames += 1;
        send(sseFrame('inbox', read));
        if (presence && !closed && !registered) {
          registered = true;
          connections.set(seat, { count: (connections.get(seat)?.count ?? 0) + 1, at: now() });
          publishPresence();
        }
      } catch (error) {
        counters.readFailures += 1;
        log('read-failed', { seat, error: String(error).slice(0, 200) });
        send(sseFrame('error', { error: String(error).slice(0, 200) }));
      }
    };
    const ring = (): void => {
      if (closed || debounce !== null) return; // one read for every ring inside the window
      debounce = sched.set(pushInbox, policy.bellDebounceMs);
    };
    const close = (reason: string): void => {
      if (closed) return;
      closed = true;
      if (registered) {
        const row = connections.get(seat)!;
        row.count -= 1;
        if (row.count === 0) connections.delete(seat);
        publishPresence();
      }
      counters.open -= 1;
      if (debounce !== null) sched.clear(debounce);
      if (keepalive !== null) sched.cancel(keepalive);
      for (const stop of stops) { try { stop(); } catch { /* fail-soft */ } }
      try { controller?.close(); } catch { /* already closed */ }
      req.signal.removeEventListener('abort', onAbort);
      log('close', { seat, reason });
    };
    const onAbort = (): void => close('aborted');
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
        counters.open += 1;
        counters.opened += 1;
        log('open', { seat });
        // Subscribe BEFORE the first read: a post between the read and the watch would otherwise wait for the next ring.
        try { stops.push(deps.watchBell(seat, ring)); } catch (error) { log('bell-watch-failed', { seat, error: String(error).slice(0, 200) }); }
        if (deps.watchBus) {
          try { stops.push(deps.watchBus(seat, (items) => { if (items.length > 0) send(sseFrame('bus', items)); })); }
          catch (error) { log('bus-watch-failed', { seat, error: String(error).slice(0, 200) }); }
        }
        keepalive = sched.every(() => {
          send(': ka\n\n');
          if (!closed && registered) {
            connections.get(seat)!.at = now();
            publishPresence();
          }
        }, policy.keepaliveMs);
        pushInbox();
      },
      cancel() { close('client-gone'); },
    });
    if (!closed) req.signal.addEventListener('abort', onAbort, { once: true });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' } });
  };

  return { handle, stats: () => ({ ...counters }), presenceWritten: async () => { while (writing) await writing; } };
}

// ── live (HQ nexus) ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One watch on the HQ bell folder shared by every open stream (30 remote hands = one inotify watch, not 30). A stat watch per
 * subscribed bell file backs it (macOS HQ: fs.watch is silent under a symlinked path · src/tui/seat-mail-arrival defaultBellWatch).
 */
export function createSharedBellHub(dir: string, deps: {
  watchDir?: (dir: string, onFile: (file: string | null) => void) => () => void;
  watchFile?: (path: string, onChange: () => void) => () => void;
} = {}): { subscribe(seat: string, onRing: () => void): () => void; size(): number } {
  const { join } = require('node:path') as typeof import('node:path');
  const listeners = new Map<string, Set<() => void>>();
  const fileStops = new Map<string, () => void>();
  let stopDir: (() => void) | null = null;
  const watchDir = deps.watchDir ?? ((d, onFile) => {
    const fs = require('node:fs') as typeof import('node:fs');
    let real = d;
    try { fs.mkdirSync(d, { recursive: true }); real = fs.realpathSync(d); } catch { /* keep d */ }
    const w = fs.watch(real, { persistent: false }, (_e, f) => onFile(f === null || f === undefined ? null : String(f)));
    w.on('error', () => { try { w.close(); } catch { /* gone */ } });
    return () => { try { w.close(); } catch { /* gone */ } };
  });
  const watchFile = deps.watchFile ?? ((path, onChange) => {
    const fs = require('node:fs') as typeof import('node:fs');
    // Source: the local bell's stat watch is 200 ms for one seat; here it only backs the folder watch, so 1 s per file.
    fs.watchFile(path, { interval: 1_000, persistent: false }, (curr, prev) => { if (curr.mtimeMs !== prev.mtimeMs || curr.ino !== prev.ino) onChange(); });
    return () => { try { fs.unwatchFile(path); } catch { /* gone */ } };
  });
  const fire = (file: string): void => {
    const seat = file.endsWith('.bell') ? file.slice(0, -'.bell'.length) : null;
    if (seat === null) return;
    const targets = seat === 'ALL' ? [...listeners.values()].flatMap((s) => [...s]) : [...(listeners.get(seat) ?? [])];
    for (const fn of targets) { try { fn(); } catch { /* a listener never breaks the hub */ } }
  };
  const ensureFile = (file: string): void => {
    if (fileStops.has(file)) return;
    try { fileStops.set(file, watchFile(join(dir, file), () => fire(file))); } catch { /* the folder watch still hears it */ }
  };
  return {
    subscribe(seat, onRing) {
      if (stopDir === null) {
        try { stopDir = watchDir(dir, (f) => { if (f === null) { for (const s of listeners.keys()) fire(`${s}.bell`); } else fire(f); }); }
        catch { stopDir = null; }
      }
      let set = listeners.get(seat);
      if (!set) { set = new Set(); listeners.set(seat, set); }
      set.add(onRing);
      ensureFile(`${seat}.bell`);
      ensureFile('ALL.bell');
      return () => {
        const s = listeners.get(seat);
        s?.delete(onRing);
        if (s && s.size === 0) {
          listeners.delete(seat);
          fileStops.get(`${seat}.bell`)?.(); fileStops.delete(`${seat}.bell`);
        }
        if (listeners.size === 0) {
          fileStops.get('ALL.bell')?.(); fileStops.delete('ALL.bell');
          try { stopDir?.(); } catch { /* gone */ }
          stopDir = null;
        }
      };
    },
    size: () => listeners.size,
  };
}

let live: HqMailStreamServer | undefined;

/** The nexus's one stream server (loaded on the first `/hq/mail/stream` request — nothing at daemon boot). */
export function liveHqMailStream(): HqMailStreamServer {
  if (live) return live;
  const { readHqSeatMail } = require('./hq-mail-rest.js') as typeof import('./hq-mail-rest.js');
  const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
  const { seatBellDir } = require('../../msg/seat-bell.js') as typeof import('../../msg/seat-bell.js');
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const { isDeclaredFederationSeat } = require('../../msg/seat-mail-trust.js') as typeof import('../../msg/seat-mail-trust.js');
  const hub = createSharedBellHub(seatBellDir(defaultMsgStorePath()));
  live = createHqMailStreamServer({
    read: (seat) => readHqSeatMail(seat, 0),
    watchBell: (seat, onRing) => hub.subscribe(seat, onRing),
    watchBus: (seat, onItems) => {
      const { watchBus } = require('../../op-context-bus/bus.js') as typeof import('../../op-context-bus/bus.js');
      const { liveBusSpacesForSeat } = require('../../op-context-bus/spaces.js') as typeof import('../../op-context-bus/spaces.js');
      const { elanousStateRoot } = require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js');
      const root = elanousStateRoot();
      // From the current tail: the stream carries new bus items only (a remote seat's bus is a wake, not a history read).
      const stops = liveBusSpacesForSeat(seat).map((s) => watchBus(root, (items) => onItems(items), { space: s.space }));
      return () => { for (const stop of stops) { try { stop(); } catch { /* gone */ } } };
    },
    policy: liveHqMailPolicy,
    presence: { root: effectiveInstanceRoot(), authorize: isDeclaredFederationSeat },
    log: (event, data) => {
      try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('remote-hand.mail-stream', event, data); } catch { /* fail-soft */ }
    },
  });
  return live;
}
