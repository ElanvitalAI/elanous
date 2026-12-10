// els attach client — one long connection to the owner for one pane: frames in, `input`/`resize` lines out. Closing the
// connection (detach) never touches the pane. The terminal drawing lives in attach-view.ts; this file only speaks the wire.

import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { elsSocketPathProblem } from './protocol.js';
import { createLineDecoder } from './wire.js';
import { AUTH_PANE_TOKEN_ENV, AUTH_OWNER_TOKEN_ENV } from './server-auth.js';

import type { WheelRoute } from '../pty-shell/registry.js';

const WHEEL_ROUTES: readonly string[] = ['mouse-sgr', 'mouse-x10', 'arrows', 'host'];
const isWheelRoute = (value: unknown): value is WheelRoute => typeof value === 'string' && WHEEL_ROUTES.includes(value);
export interface AttachFrame { readonly pane: string; readonly seq: number; readonly cols: number; readonly rows: number; readonly screen: string; /** Lines this frame is scrolled above the live bottom (0 = live). */ readonly back: number; /** ELS-WHEEL-SCROLLBACK (OP #136704): the pane tracks its own mouse on an alternate screen — a wheel there belongs to the pane program as bytes, not to the els scrollback (which is empty there). */ readonly wheelPassthrough?: boolean; /** ELS-WHEEL-HISTORY: where a wheel over the pane goes — absent = the els scrollback (host). */ readonly wheelRoute?: WheelRoute; /** ELS-OP-INPUT-FLICKER: false = another view owns the pane size (do not re-assert). */ readonly sizeOwner?: false }

export interface AttachPtySnapshot {
  readonly pane: string;
  readonly cols: number;
  readonly rows: number;
  readonly screen: string;
  readonly baseOffset: number;
  readonly fromOffset: number;
  readonly offset: number;
  readonly truncated: boolean;
  /** True when zero bytes arrived during async screen render; false when continuous output required a follow-up frame. */
  readonly screenAligned?: boolean;
  readonly bytes: Buffer;
}

export interface AttachPtyBytes {
  readonly pane: string;
  readonly seq: number;
  readonly offset: number;
  readonly endOffset: number;
  readonly data: Buffer;
}

export interface AttachHandlers {
  readonly onFrame: (frame: AttachFrame) => void;
  /** The stream ended: the pane exited, the server went away, or the attach was refused (`exitCode` 1/2). */
  readonly onEnd: (exitCode: 0 | 1 | 2, reason: string) => void;
  /** A line the server refused (a bad input or resize); the attach stays open. */
  readonly onError?: (message: string) => void;
  /** Request from this pane's verified child to select another pane in this view. */
  readonly onFocus?: (pane: string, acknowledge: (accepted: boolean) => void) => void;
  /** ELS-PTY-SNAPSHOT: initial snapshot frame (screen grid + raw bytes + exact byte offset). */
  readonly onSnapshot?: (snapshot: AttachPtySnapshot) => void;
  /** ELS-PTY-SNAPSHOT: ordered raw PTY byte chunk arriving strictly after the snapshot offset. */
  readonly onBytes?: (chunk: AttachPtyBytes) => void;
  /** ELS-DRAG-COPY: the pane program wrote this text to its clipboard (OSC 52 — e.g. its own drag selection). */
  readonly onClipboard?: (text: string) => void;
}

export interface Attached {
  readonly input: (bytes: string) => void;
  readonly resize: (cols: number, rows: number) => void;
  /** Scroll the view into the pane's scrollback: positive = towards older lines. */
  readonly scroll: (lines: number) => void;
  readonly detach: () => void;
}

/** D1a: the credential this attach presents, read FRESH at every (re)attach. A pane process carries its pane token. An owner
 *  terminal (the person's `els attach`) carries the OWNER token of the server run it started against — a restart mints a new
 *  one and rewrites the owner-token file next to the socket, so an owner holder re-reads that file instead of reusing a
 *  token no running server knows (that attach would be a view-only outsider: typing refused). Only a process that already
 *  holds an owner token does this: a pane process (pane token) never reads the owner file, so nothing is promoted here. */
function attachAuth(socketPath: string): string | undefined {
  const pane = process.env[AUTH_PANE_TOKEN_ENV];
  if (pane) return pane;
  const owner = process.env[AUTH_OWNER_TOKEN_ENV];
  if (!owner) return undefined;
  try { return readFileSync(join(dirname(socketPath), 'owner-token'), 'utf8').trim() || owner; }
  catch { return owner; }
}

/** ELS-PER-CLIENT-FOCUS: when this view's person last touched a pane (keys, mouse, wheel) — process start counts (the
 *  person just ran the view). Every attach line says how long ago, so a re-attach after a server restart does not take
 *  the pane size away from another view whose person is typing now. Process-wide: one view process = one person. */
let personActiveAt = Date.now();
export const notePersonActivity = (at: number = Date.now()): void => { personActiveAt = Math.max(personActiveAt, at); };
export const personIdleMs = (now: number = Date.now()): number => Math.max(0, now - personActiveAt);

export function attachEls(socketPath: string, pane: string, size: { cols: number; rows: number }, handlers: AttachHandlers, opts?: { diff?: boolean; byteStream?: boolean; afterOffset?: number; byteAck?: boolean }): Attached {
  let ended = false;
  const tooLong = elsSocketPathProblem(socketPath);
  // JUD-B must #107737: end 는 socket 선언 뒤에 정의한다 — tooLong 조기 반환 경로에는 socket 이 없어서, end 가
  // socket.destroy() 를 참조하면 queueMicrotask 의 end(1, tooLong) 이 TDZ ReferenceError 로 프로세스를 죽인다.
  if (tooLong) { queueMicrotask(() => { if (!ended) { ended = true; handlers.onEnd(1, tooLong); } }); return { input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} }; }
  const socket = createConnection(socketPath);
  // D1a must-1(JUD-B #107693): end 는 소켓도 닫는다 — 서버가 end 를 보내면 절반만 닫힌 연결이 남아 서버의 close() 를
  // 묶어둔다(els serve SIGTERM 이 끝나지 않는다). end 를 받은 클라 소켓은 즉시 완전히 닫는다.
  const end = (exitCode: 0 | 1 | 2, reason: string): void => { if (!ended) { ended = true; socket.destroy(); handlers.onEnd(exitCode, reason); } };
  const write = (value: object): void => { if (!ended && !socket.destroyed) socket.write(`${JSON.stringify(value)}\n`); };
  // JUD #39096 ⓒ (OP #107528): the typing lines (input/resize) are owner-token-only at the door, so the attach
  // client presents the same credential `requestEls` does — the pane token of the pane it lives in, or the owner
  // token the CLI loaded from the owner-token file. Without it the connection stays view-only (outsider: attach
  // yes, typing denied). The server's auth ack line is neither frame/end/error, so the decoder ignores it.
  const auth = attachAuth(socketPath);
  if (auth) write({ op: 'auth', token: auth, pid: process.pid });
  // The attach line is queued right behind the auth line (Node buffers writes in order until the socket connects),
  // so an `input`/`resize` called before `connect` can only follow it, never overtake it.
  // ELS-ATTACH-FRAME-DIFF (OP #127484 ③): `diff:true` asks the server for row diffs; the assembler below rebuilds the
  // full screen before the handlers see it, so the AttachHandlers contract (a full frame) never changes.
  const wantsBytes = opts?.byteStream === true || handlers.onSnapshot !== undefined || handlers.onBytes !== undefined;
  write({ op: 'attach', pane, frameAck: true, cols: size.cols, rows: size.rows, idleMs: personIdleMs(), ...(opts?.diff ? { diff: true } : {}), ...(handlers.onFocus ? { focusEvents: true } : {}), ...(wantsBytes ? { byteStream: true } : {}), ...(opts?.byteAck === true ? { byteAck: true } : {}), ...(typeof opts?.afterOffset === 'number' ? { afterOffset: opts.afterOffset } : {}) });
  // The row-diff assembler: the last full screen this attach assembled. A `frame` (always full) resets it; a
  // `frame-diff` patches the changed rows. Cleared on end — a re-attach starts from a server full frame again.
  let assembled: string[] | undefined;
  const lines = createLineDecoder((line) => {
    let value: { type?: string; exitCode?: 0 | 1 | 2; message?: string } & Partial<AttachFrame> & { count?: unknown; lines?: unknown; id?: unknown; baseOffset?: unknown; fromOffset?: unknown; offset?: unknown; endOffset?: unknown; truncated?: unknown; screenAligned?: unknown; bytes?: unknown; data?: unknown };
    try { value = JSON.parse(line) as typeof value; } catch { end(1, 'els: malformed frame from the els server'); return; }
    // The door answers a refused attach with a plain result line (no `type`) and closes: that refusal is the end, with its own
    // words — left to the socket close it would read as «the server closed the connection», the signal views retry on.
    // (The auth ack is also a plain result line, but with exitCode 0.)
    if (value && value.type === undefined && typeof value.exitCode === 'number' && value.exitCode !== 0) { end(value.exitCode, value.message ?? 'refused'); return; }
    if (value.type === 'frame' && typeof value.screen === 'string') {
      // The assembler baseline is the same body the server diffs against — renderScreen's scroll header stripped —
      // so a diff row index after a scroll → live return addresses the row the server means (JUD #127758).
      assembled = value.screen.replace(/^\[screen \d+x\d+ scrolled-back=\d+\]\n/, '').split('\n');
      handlers.onFrame({ pane: String(value.pane), seq: Number(value.seq), cols: Number(value.cols), rows: Number(value.rows), back: Number(value.back ?? 0), screen: value.screen, ...(value.wheelPassthrough === true ? { wheelPassthrough: true } : {}), ...(isWheelRoute(value.wheelRoute) ? { wheelRoute: value.wheelRoute } : {}), ...(value.sizeOwner === false ? { sizeOwner: false as const } : {}) });
      write({ op: 'frame-ack', seq: value.seq });
    } else if (value.type === 'clipboard') {
      const text = (value as { text?: unknown }).text;
      if (typeof text === 'string' && text) handlers.onClipboard?.(text);
    } else if (value.type === 'frame-diff') {
      const count = Number(value.count);
      const rows = Array.isArray(value.lines) ? value.lines : [];
      if (!assembled || !Number.isFinite(count) || count < 0) return;   // a diff before any full frame, or malformed: ignore, the next full frame repairs it
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const i = Number((row as { i?: unknown }).i);
        const t = (row as { t?: unknown }).t;
        if (Number.isInteger(i) && i >= 1 && i <= count && typeof t === 'string') assembled[i - 1] = t;
      }
      handlers.onFrame({ pane: String(value.pane), seq: Number(value.seq), cols: Number(value.cols), rows: Number(value.rows), back: Number(value.back ?? 0), screen: assembled.join('\n'), ...(value.wheelPassthrough === true ? { wheelPassthrough: true } : {}), ...(isWheelRoute(value.wheelRoute) ? { wheelRoute: value.wheelRoute } : {}), ...(value.sizeOwner === false ? { sizeOwner: false as const } : {}) });
      write({ op: 'frame-ack', seq: value.seq });
    } else if (value.type === 'pty-snapshot' && typeof value.bytes === 'string' && typeof value.screen === 'string') {
      handlers.onSnapshot?.({
        pane: String(value.pane),
        cols: Number(value.cols),
        rows: Number(value.rows),
        screen: value.screen,
        baseOffset: Number(value.baseOffset ?? 0),
        fromOffset: Number(value.fromOffset ?? 0),
        offset: Number(value.offset ?? 0),
        truncated: value.truncated === true,
        ...(typeof value.screenAligned === 'boolean' ? { screenAligned: value.screenAligned } : {}),
        bytes: Buffer.from(value.bytes, 'base64'),
      });
    } else if (value.type === 'pty-bytes' && typeof value.data === 'string') {
      handlers.onBytes?.({
        pane: String(value.pane),
        seq: Number(value.seq ?? 0),
        offset: Number(value.offset ?? 0),
        endOffset: Number(value.endOffset ?? 0),
        data: Buffer.from(value.data, 'base64'),
      });
      // ELS-PTY-BYTE-ACK: the viewer confirms each byte chunk so the server's unacked window stays
      // bounded (DESKTOP-APP.md §4.3/§5-4). The default attach acks automatically — the
      // acked-seq counter stays monotone because the server numbers chunks per attach.
      if (opts?.byteAck === true) write({ op: 'byte-ack', seq: Number(value.seq ?? 0) });
    } else if (value.type === 'focus' && typeof value.pane === 'string' && typeof value.id === 'string') {
      const id = value.id;
      handlers.onFocus?.(value.pane, accepted => write({ op: 'focus-ack', id, accepted }));
    }
    else if (value.type === 'end') end(value.exitCode ?? 0, value.message ?? '');
    else if (value.type === 'error') handlers.onError?.(value.message ?? 'refused');
  });
  socket.on('data', (chunk: Buffer) => lines.push(chunk));
  socket.on('error', (error: NodeJS.ErrnoException) => {
    end(1, error.code === 'ENOENT' || error.code === 'ECONNREFUSED' ? 'els: no els server is running — start it with `els serve` (or `elanous side serve`)' : `els: ${error.message}`);
  });
  socket.on('close', () => end(1, 'els: the els server closed the connection'));
  return {
    input: (bytes) => { notePersonActivity(); write({ op: 'input', bytes }); },
    resize: (cols, rows) => write({ op: 'resize', cols, rows }),
    scroll: (lines) => { notePersonActivity(); write({ op: 'scroll', lines }); },
    detach: () => { if (!ended) { ended = true; socket.end(); } },
  };
}

/** D1a(ELS-SERVER-RESTART-SURVIVE): the ends a client can ride out — the els server going away (a restart, an update,
 *  a dropped socket). A pane that exited, a pane that never existed and a malformed stream are real ends: retrying
 *  them would lie. The strings are the wire's own words (this file's error paths, the request client's no-server and
 *  timeout lines, the server's stopping message). */
export const RECONNECT_NOTE = 'els server restarting — reconnecting…';
/** The status-line note after a frame arrived: the reconnect note (and its «typed chars held» tail) goes with the wait, any other note stays. */
export const noteAfterFrame = (note: string): string => (note.startsWith(RECONNECT_NOTE) ? '' : note);
// ELS-CLIENT-RECONNECT-ON-SERVER-RESTART (P0 · 12-05): a server killed or restarted under a live connection surfaces as the
// socket's own errno — `els: read ECONNRESET` (the 12-05 kick-out on every rail), `write EPIPE`, `connect ENOENT` (the socket
// file is gone between the old server's exit and the new one's bind). Those are the server going away, not a real end.
const SERVER_AWAY = /no els server is running|closed the connection|did not answer|the server is stopping|\bE(?:CONNRESET|PIPE|NOTCONN|CONNREFUSED|CONNABORTED)\b|connect ENOENT|socket hang up/;
export function isServerAway(reason: string): boolean {
  return SERVER_AWAY.test(reason);
}
/** The server announced its own stop (a graceful restart): the client may try again at once, not after a backoff step. */
export function isRestartAnnounced(reason: string): boolean {
  return /the server is stopping/.test(reason);
}
