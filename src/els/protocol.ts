// The els request protocol and socket addressing (CHAIN-CUT-10): what a CLIENT of the els server needs — the socket
// paths, this host's name, the liveness probe and the request union — without loading the server (~80 runtime
// imports). src/els/server.ts re-exports all of it unchanged.
import type { SideCommand } from './client-layout.js';
import { createConnection } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import type { ChildScene, ChildSource } from './child-tabs.js';
import type { OverlayRequest } from './overlay-registry.js';
import type { ChannelRequest } from './channel-log.js';
import type { SideShellRequest } from './side-shell.js';
import type { ElnInputRequest } from './eln-input.js';
import type { PopupTerminalRequest } from './popup-terminal.js';
import type { RuntimeClaim } from './seat-runtime.js';

/** This host's name in addresses (`host:ws/tab/pane`): ELANOUS_ELS_HOST, else the short machine name. */
export function elsHostName(): string {
  return process.env.ELANOUS_ELS_HOST?.trim() || hostname().split('.')[0] || 'local';
}

export function elsSocketPath(stateRoot: string = elanousStateRoot()): string {
  return join(stateRoot, 'els', 'els.sock');
}

/** Tool routing is a separate door, not a security boundary against processes with the same OS uid. */
export function elsToolSocketPath(stateRoot: string = elanousStateRoot()): string {
  return join(stateRoot, 'els', 'ctl.sock');
}

// 출처: sockaddr_un.sun_path is 104 bytes on macOS (108 on Linux) including the terminating NUL.
const MAX_SOCKET_PATH_BYTES = 103;

/** Why `socketPath` cannot be a Unix socket here, or undefined when it can. */
export function elsSocketPathProblem(socketPath: string): string | undefined {
  const bytes = Buffer.byteLength(socketPath);
  return bytes > MAX_SOCKET_PATH_BYTES
    ? `els: the state dir is too deep for a Unix socket (${socketPath} is ${bytes} bytes; at most ${MAX_SOCKET_PATH_BYTES})`
    : undefined;
}

export type ElsRequest =
  | { readonly op: 'baton'; readonly action: 'hand' | 'take' | 'return' | 'status' | 'auto-hand' | 'auto-return' | 'auto-skip'; readonly owner?: string; readonly acting?: string; readonly reason?: string; readonly ttlMs?: number; readonly handoff?: string; readonly exclude?: readonly number[] }
  | PopupTerminalRequest
  | { readonly op: 'ping' }
  | { readonly op: 'lifecycle'; readonly action: 'refresh'; readonly sha: string }
  | { readonly op: 'lifecycle'; readonly action: 'reap'; readonly pid: number }
  | { readonly op: 'event'; readonly pane?: string }
  | { readonly op: 'auth'; readonly token?: string; readonly runtimeToken?: string; readonly pid?: number }
  /** OP #128880: a holder verifies a credential-request nonce against this server process (kernel peer pid +
   *  holder generation start + the memory-only generation nonce) before its pane token ever leaves the holder. */
  | { readonly op: 'adopt-verify'; readonly pane: string; readonly holderPid: number; readonly holderStart?: string; readonly nonce: string; readonly challenge?: string }
  | { readonly op: 'build'; readonly pane: string; readonly sha: string; readonly version?: string; readonly stamp?: string }
  /** ELS-SIDEBAR-INCREMENTAL: `sinceRev` — the last listing rev this caller saw. When the listing is byte-identical the
   * server answers `{unchanged: true, rev}` and omits the body (a 1 s poll loop pays one tiny round trip, not a re-render). */
  | { readonly op: 'ls'; readonly sinceRev?: string; /** only «when was a person last active in the open view of each pane» */ readonly people?: true }
  | { readonly op: 'where' }
  | { readonly op: 'side-panel'; readonly command: SideCommand }
  | { readonly op: 'subscribe' }
  /** ELS-ZAXIS: the overlay registry (open · close · raise · lower · focus · update · list) — act-view tier (#40244 §2-3). */
  | ({ readonly op: 'overlay' } & OverlayRequest)
  /** ELS-ZAXIS: read-only push of the overlay stack on this connection (the attach app's z axis). */
  | { readonly op: 'overlay-watch'; readonly viewerId?: string }
  /** ELS-CHANNEL P0: the channel log (post · read · list · ack · wait · hold · resume · open). The sender is the server-authenticated caller. */
  | ({ readonly op: 'channel' } & ChannelRequest)
  | { readonly op: 'grep'; readonly pattern: string }
  /** ELS-ATTACH: a file into an open agent pane's input line (@-mention / path · never Enter) — src/els/eln-attach.ts. */
  | { readonly op: 'eln-attach'; readonly path: string; readonly source: string; readonly ws?: string; readonly pane?: string }
  /** ELS-SIDE-SHELL-PTY-LOOP: the right panel's shell, driven by an eln tab (SideShell) or the person (ctrl+b y / Y) — src/els/side-shell.ts. */
  | SideShellRequest
  /** ELN-INPUT-API: a structured request to an eln tab's input line (attach · paste · draft · submit · state) — src/els/eln-input.ts. */
  | ElnInputRequest
  /** ELS-SIDE-SHELL-PTY-LOOP PR2 (대표 «els 토스트에서 y/n 으로 같은 승인 카드에 답»): the els owner view answers an open side-shell
   *  approval card (surface tui · by tui:els-owner) — the same card the desktop/PWA row and Telegram answer; first answer wins. */
  | { readonly op: 'side-ask'; readonly id: string; readonly approve: boolean }
  /** `cli` (CLI-WORKER-ADAPTER-5): open a structured codex app-server / claude stream-json worker tab instead of a PTY — `command` stays empty. */
  | { readonly op: 'new'; readonly ws: string; readonly cwd: string; readonly command: readonly string[]; readonly title?: string; readonly uniqueSeat?: string; readonly showPopup?: boolean; readonly workdir?: import('../worker/workdir-contract.js').ElanWorkdirContract; readonly cli?: 'codex' | 'claude' }
  | { readonly op: 'read'; readonly pane: string; readonly at?: { readonly ws: string; readonly tab: string }; readonly ansi?: boolean }
  /** `line`: a whole line — Enter after the text, queued while the pane's turn runs (the local-operator `do` fallback, a
   *  fleet steer). Absent = text only, never Enter (`els send --no-enter` · `els pane send-text` · ELS-NO-ENTER-SENDS-ENTER). */
  | { readonly op: 'send'; readonly pane: string; readonly text: string; readonly line?: boolean }
  | { readonly op: 'status'; readonly pane: string }
  | { readonly op: 'send-verified'; readonly pane: string; readonly text: string; readonly requireEmpty?: boolean }
  | { readonly op: 'attach'; readonly pane: string; readonly cols?: number; readonly rows?: number; readonly diff?: boolean; readonly focusEvents?: boolean; readonly frameAck?: boolean; readonly byteStream?: boolean; readonly byteAck?: boolean; readonly afterOffset?: number;
      /** ELS-PER-CLIENT-FOCUS: ms since this view's person last typed — a re-attach takes the pane size only from a view idle longer. */
      readonly idleMs?: number }
  | { readonly op: 'seat-focus'; readonly pane: string }
  | { readonly op: 'focus-empty'; readonly ws: string }
  | { readonly op: 'focus-ack'; readonly id: string; readonly accepted: boolean }
  | { readonly op: 'frame-ack'; readonly seq: number }
  | { readonly op: 'byte-ack'; readonly seq: number }
  // #38608 REVIEW must ② — `input` is the raw person path (attach keystrokes, `els pane run`/`send-keys`):
  // control bytes stay raw by design. A top-level input names its pane; an attach stream supplies the attached pane.
  | { readonly op: 'input'; readonly bytes: string; readonly pane?: string }
  | { readonly op: 'resize'; readonly cols: number; readonly rows: number }
  /** Attach connection only: move this view `lines` up (positive) or down into the pane's scrollback; any typed input returns to the bottom; new pane output does not move a scrolled view (ELS-SCROLLUP-NO-SNAP). */
  | { readonly op: 'scroll'; readonly lines: number }
  | { readonly op: 'coordinator'; readonly ws: string; readonly seat?: string }
  | { readonly op: 'hq-coordinator'; readonly seat: string }
  | { readonly op: 'move-tab'; readonly tab: string; readonly ws: string }
  | { readonly op: 'reorder'; readonly kind: string; readonly id: string; readonly before?: string }
  | { readonly op: 'rename'; readonly kind: string; readonly id: string; readonly name: string }
  /** `confirmed`: the person said yes (the view's y / button) — the control door refuses close without it (#39143). */
  | { readonly op: 'close'; readonly pane: string; readonly duplicate?: { target: string; keep: string; seat: string; idleMs: number }; readonly confirmed?: boolean }
  | { readonly op: 'close-workspace'; readonly ws: string; readonly confirmed?: boolean }
  | { readonly op: 'close-tab'; readonly tab: string; readonly confirmed?: boolean; readonly proxyConfirmed?: boolean }
  | { readonly op: 'do'; readonly pane: string; readonly text: string; readonly from: string; readonly at?: { readonly ws: string; readonly tab: string } }
  | { readonly op: 'snapshot'; readonly pane: string }
  /** ELS-TILE-MODE: the pane's current ANSI screen from memory — read-only, nothing persisted (the tile grid's refresh). */
  | { readonly op: 'tile-frame'; readonly pane: string }
  | { readonly op: 'record'; readonly pane: string }
  | { readonly op: 'input-line'; readonly pane: string; readonly text: string; readonly from: string; readonly at?: { readonly ws: string; readonly tab: string } }
  | { readonly op: 'interrupt'; readonly pane: string }
  | { readonly op: 'seat-set'; readonly seat: string; readonly runtime?: RuntimeClaim }
  | { readonly op: 'seat-bind'; readonly seat: string; readonly pane: string }
  | { readonly op: 'child'; readonly action: 'start' | 'progress' | 'status' | 'end' | 'scene' | 'pin' | 'unpin' | 'dismiss' | 'tree' | 'summary';
      readonly id?: string; readonly ws?: string; readonly cwd?: string; readonly source?: ChildSource; readonly label?: string;
      readonly parent?: string; readonly immediateTab?: boolean; readonly line?: string; readonly state?: 'working' | 'blocked' | 'idle'; readonly ok?: boolean; readonly summary?: string;
      readonly scene?: ChildScene }
  | { readonly op: 'capsule'; readonly action: 'list' | 'open' | 'close' | 'steer' | 'promote' | 'read';
      readonly workerId?: string; readonly pane?: string; readonly input?: string; readonly from?: string; readonly ws?: string }
  /** CLI-WORKER-SOCKET-COMMANDS: drive a CLI worker tab opened with `new {cli}` — send (new turn) · steer (mid-turn) · answer (the open approval). */
  | { readonly op: 'cli-worker'; readonly action: 'send' | 'steer' | 'answer'; readonly pane: string; readonly text?: string; readonly allow?: boolean; readonly id?: string };

/**
 * Is something listening on `socketPath`? Only a refused or missing socket counts as «nobody»: a connection that is
 * accepted is a live server, however long it takes to answer.
 */
export function elsSocketTaken(socketPath: string): Promise<'live' | 'dead' | 'none'> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    socket.on('connect', () => { socket.destroy(); resolve('live'); });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(error.code === 'ENOENT' ? 'none' : error.code === 'ECONNREFUSED' ? 'dead' : 'live');
    });
  });
}
