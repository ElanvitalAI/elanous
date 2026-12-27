// DESKTOP-NEEDS-YOU-STRIP (0.4.5 P0 · 대표 12-04 10:15 «pane state comes from eln's structured turn/approval/tool events, not
// screen scraping») — the daemon hosts the agent-event wire (src/agent-events/protocol.ts) for the desktop's terminal panes.
// A desktop pane's shell gets ELANOUS_EVENT_SOCKET / _PANE / _WS (desktopPaneEventEnv), so an `eln` started in that pane
// reports its seat state, turns and children here (src/agent-events/emit.ts — the same emitter els reads). This keeps only
// the LAST state per pane and the pane's children in memory: no file, no timer, no polling.
//
// Wire: one JSON frame per line, one JSON answer line per frame ({"exitCode":0,"message":"ok"}). An `auth` line (a pane
// token inherited from an els parent) is answered ok — the socket is the owner's (mode 0600) and holds only state words.

import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ENV_EVENT_PANE, ENV_EVENT_SOCKET, ENV_EVENT_WS, parseEventFrame } from '../agent-events/protocol.js';
import { debug } from '../debug/log.js';
import { DESKTOP_PANE_ID } from '../maturity/desktop-overview.js';
import { DESKTOP_PANE_FRAME_CHARS, type DesktopPaneHandoff } from '../maturity/desktop-pane-handoff.js';
import { MsgStore } from '../msg/msg-store.js';
import { defaultMsgStorePath } from '../msg/msg-path.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { isWorkerState, type WorkerState } from '../worker/contract.js';
import type { OverviewChild, PaneEventFacts } from '../maturity/desktop-overview.js';

/** The workspace name a desktop pane's emitter reports (frames from any other ws are not desktop panes). */
export const DESKTOP_PANE_WS = 'desktop';
/** 출처: macOS sun_path is 104 bytes — a longer path cannot be bound, so it moves under the OS temp dir. */
const MAX_SOCKET_PATH = 100; // not-policy: unix sun_path is 104 (macOS) / 108 (Linux) bytes — an OS limit, not a knob

export interface PaneEventRecord {
  event: PaneEventFacts | null;
  released: boolean;
  children: Map<string, OverviewChild>;
}

export function paneEventToWorkerState(event: Pick<PaneEventFacts, 'state' | 'code' | 'reason'>): WorkerState | undefined {
  switch (event.code) {
    case 'STALLED': return 'stalled';
    case 'WAITING_APPROVAL': case 'WAITING_REPLY': return 'needs-approval';
    case 'BLOCKED': return event.reason === 'PROVIDER_ERROR' ? 'failed' : 'needs-approval';
    case 'EXITED': return 'done';
  }
  if (event.state === 'waiting-input' || event.state === 'blocked') return 'needs-approval';
  if (event.state === 'exited') return 'done';
  if (isWorkerState(event.state)) return event.state;
  return undefined;
}

export class DesktopPaneEventStore {
  private readonly panes = new Map<string, PaneEventRecord>();
  private readonly lastSeq = new Map<string, number>();
  /** childrenKept = graphs/policies/desktop-overview.yaml panes.children_kept. */
  constructor(
    private readonly childrenKept: number,
    private readonly messagePath = defaultMsgStorePath(),
    private readonly watchStore?: Pick<WorkerRegistryStore, 'appendEvent'>,
  ) {}

  /** Apply one decoded frame. Returns false for a frame that is not for a desktop pane, or out of order. */
  apply(raw: unknown): boolean {
    const parsed = parseEventFrame(raw);
    if (!parsed.ok) return false;
    const frame = parsed.frame;
    if (frame.ws !== DESKTOP_PANE_WS || !frame.pane) return false;
    const seen = this.lastSeq.get(frame.sid) ?? 0;
    if (frame.seq <= seen) return false;
    this.lastSeq.set(frame.sid, frame.seq);
    let record = this.panes.get(frame.pane);
    if (!record) { record = { event: null, released: false, children: new Map() }; this.panes.set(frame.pane, record); }
    const e = frame.event;
    if (e.kind === 'state') {
      // Every state frame goes on: the actor register coalesces repeats and refreshes the heartbeat on its own clock (#43722).
      void import('./pane-world-actor.js').then(m => m.heartbeatDesktopPaneQuietly(frame.pane!, e)).catch(() => { /* best-effort */ });
      record.released = false;
      record.event = { state: e.state, ...(e.code ? { code: e.code } : {}), ...(e.reason ? { reason: e.reason } : {}), ...((e.message ?? e.detail) ? { message: e.message ?? e.detail } : {}), at: frame.at };
      this.watchStore?.appendEvent({
        workerId: `pane:desktop/${frame.pane}`,
        type: 'state',
        toState: paneEventToWorkerState(e) ?? null,
        paneId: frame.pane,
        eventId: `${frame.sid}:${frame.seq}`,
        detail: e.code ?? e.reason ?? e.message ?? e.detail ?? e.state,
      });
    } else if (e.kind === 'release') {
      record.released = true;
      this.watchStore?.appendEvent({
        workerId: `pane:desktop/${frame.pane}`,
        type: 'stopped',
        toState: 'done',
        paneId: frame.pane,
        eventId: `${frame.sid}:${frame.seq}`,
      });
    } else if (e.kind === 'child') {
      if (e.action === 'end') {
        const known = record.children.get(e.id);
        if (known) record.children.set(e.id, { ...known, state: 'done' });
      } else {
        const known = record.children.get(e.id);
        const source = e.source ?? known?.source;
        const next: OverviewChild = {
          id: e.id,
          label: e.label ?? known?.label ?? e.id,
          ...(source ? { source } : {}),
          state: e.state ?? known?.state ?? 'working',
        };
        record.children.set(e.id, next);
        while (record.children.size > this.childrenKept) record.children.delete(record.children.keys().next().value!);
      }
      this.watchStore?.appendEvent({
        workerId: `pane:desktop/${frame.pane}`,
        type: 'output',
        paneId: frame.pane,
        eventId: `${frame.sid}:${frame.seq}`,
        detail: JSON.stringify({ kind: 'child', id: e.id, action: e.action ?? 'update', state: e.state ?? null }),
      });
    } else {
      this.watchStore?.appendEvent({
        workerId: `pane:desktop/${frame.pane}`,
        type: 'output',
        paneId: frame.pane,
        eventId: `${frame.sid}:${frame.seq}`,
        detail: e.kind,
      });
    }
    return true;
  }

  /** The pane's last report (null when it never sent one, or let go of the pane). */
  get(pane: string): { event: PaneEventFacts | null; children: OverviewChild[] } {
    const record = this.panes.get(pane);
    if (!record) return { event: null, children: [] };
    return { event: record.released ? null : record.event, children: [...record.children.values()] };
  }

  /** Project the latest handoff for each active destination without deleting pending mail. */
  readHandoffs(activePanes: readonly string[]): DesktopPaneHandoff[] {
    if (!activePanes.some(pane => DESKTOP_PANE_ID.test(pane))) return [];
    const store = new MsgStore(this.messagePath);
    try {
      const items: DesktopPaneHandoff[] = [];
      for (const to of activePanes) {
        if (!DESKTOP_PANE_ID.test(to)) continue;
        let after = 0;
        let latest: DesktopPaneHandoff | undefined;
        for (;;) {
          const messages = store.list(`session:${to}`, after, undefined, { includeAcked: true });
          if (!messages.length) break;
          for (const item of messages) {
            if (item.kind !== 'desktop-pane-handoff' || !item.from.startsWith('session:')) continue;
            const from = item.from.slice('session:'.length);
            if (DESKTOP_PANE_ID.test(from)) latest = { from, to, message: item.body };
          }
          after = messages[messages.length - 1]!.id;
        }
        if (latest) items.push(latest);
      }
      return items;
    } finally { store.close(); }
  }

  receiveHandoff(frame: Partial<DesktopPaneHandoff>, activePanes: readonly string[]): void {
    const { from, to, message } = frame;
    if (typeof from !== 'string' || typeof to !== 'string' || from === to ||
        !DESKTOP_PANE_ID.test(from) || !DESKTOP_PANE_ID.test(to)) throw new Error('Choose two distinct desktop panes.');
    if (typeof message !== 'string' || !message.trim()) throw new Error('Handoff message is empty.');
    if (!activePanes.includes(from) || !activePanes.includes(to)) throw new Error('A handoff pane is no longer active.');
    const store = new MsgStore(this.messagePath);
    try {
      store.post({ from: `session:${from}`, to: `session:${to}`, body: message, kind: 'desktop-pane-handoff', intent: 'info' });
    } finally { store.close(); }
  }

  forget(pane: string): void { this.panes.delete(pane); }
}

let host: { server: Server; socketPath: string; store: DesktopPaneEventStore } | null = null;

export function desktopPaneEventSocketPath(instanceRoot: string): string {
  const preferred = join(instanceRoot, 'run', 'desktop-pane-events.sock');
  return preferred.length <= MAX_SOCKET_PATH ? preferred : join(tmpdir(), `elanous-desktop-pane-events-${process.getuid?.() ?? 'u'}.sock`);
}

/** The process-wide store (empty until the host starts). */
export function desktopPaneEvents(): DesktopPaneEventStore {
  return host?.store ?? emptyStore;
}
const emptyStore = new DesktopPaneEventStore(0); // never applies a frame — read-only stand-in before the host starts

/** Start the host once (idempotent). Returns the socket path, or null when it cannot listen (the screen still decides). */
export function ensureDesktopPaneEventHost(
  instanceRoot: string,
  childrenKept: number,
  activePanes: () => readonly string[] = () => [],
  socketPath = desktopPaneEventSocketPath(instanceRoot),
  watchStore?: Pick<WorkerRegistryStore, 'appendEvent'>,
): string | null {
  if (host) return host.socketPath;
  try {
    mkdirSync(dirname(socketPath), { recursive: true });
    if (existsSync(socketPath)) unlinkSync(socketPath);
  } catch (error) {
    debug.log('desktop.overview', 'events-host-path-error', { socketPath, error: String(error) });
    return null;
  }
  const store = new DesktopPaneEventStore(childrenKept, join(instanceRoot, 'msg', 'messages.db'), watchStore);
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffered = '';
    socket.on('data', (chunk: string) => {
      buffered += chunk;
      if (buffered.length > DESKTOP_PANE_FRAME_CHARS) { socket.destroy(); return; }
      let end: number;
      while ((end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
        let raw: unknown;
        try { raw = JSON.parse(line); } catch { socket.write('{"exitCode":1,"message":"not json"}\n'); continue; }
        if (raw && typeof raw === 'object' && (raw as { op?: unknown }).op === 'auth') { socket.write('{"exitCode":0,"message":"ok"}\n'); continue; }
        if (raw && typeof raw === 'object' && (raw as { op?: unknown }).op === 'desktop-pane-handoff') {
          try {
            store.receiveHandoff(raw as Partial<DesktopPaneHandoff>, activePanes());
            socket.write('{"exitCode":0,"message":"ok"}\n');
          } catch (error) {
            socket.write(`${JSON.stringify({ exitCode: 1, message: error instanceof Error ? error.message : 'Handoff write failed.' })}\n`);
          }
          continue;
        }
        const ok = store.apply(raw);
        socket.write(ok ? '{"exitCode":0,"message":"ok"}\n' : '{"exitCode":0,"message":"ignored"}\n');
      }
    });
    socket.on('error', () => { /* a pane that went away mid-frame */ });
  });
  server.on('error', (error) => debug.log('desktop.overview', 'events-host-error', { socketPath, error: String(error) }));
  try {
    server.listen(socketPath, () => { try { chmodSync(socketPath, 0o600); } catch { /* best effort */ } });
    server.unref();
  } catch (error) {
    debug.log('desktop.overview', 'events-host-listen-error', { socketPath, error: String(error) });
    return null;
  }
  host = { server, socketPath, store };
  debug.log('desktop.overview', 'events-host-up', { socketPath });
  return socketPath;
}

/** The environment a desktop pane's shell starts with (only for `split-…` panes; null = no host, no env). */
export function desktopPaneEventEnv(terminalId: string, socketPath: string | null): Record<string, string> | null {
  if (!socketPath) return null;
  return { [ENV_EVENT_SOCKET]: socketPath, [ENV_EVENT_PANE]: terminalId, [ENV_EVENT_WS]: DESKTOP_PANE_WS };
}

/** Test seam: stop and forget the host. */
export function __stopDesktopPaneEventHostForTest(): void {
  if (!host) return;
  try { host.server.close(); } catch { /* already closed */ }
  try { unlinkSync(host.socketPath); } catch { /* gone */ }
  host = null;
}
