import { POPUP_WS } from './popup-workspace.js';
import { buildAge, desiredSha, gitAncestor } from './build-badge.js';
// ELS-GIT-AWARENESS-HERDR (OP #139752): the server's git label store — cached per worktree, rate-limited, refreshed by
// async child processes. A listing reads the cache only; the request path never runs or waits for git (#39546).
import { gitLabelsOf, type GitLabels } from './git-label.js';

// els core — the single owner of the journal and of the pane PTYs (one server process; src/els/server.ts hosts it).
// The journal in memory is the truth; every change is saved by this module and nothing else writes the file.
// Rules that keep it correct without a lock:
//   - a pane is only added once its PTY exists AND the journal is saved; a failed save kills the PTY again,
//   - `exited` is recorded the moment the PTY ends and is final: a read or send that finishes later never overwrites
//     the exit state or the screen; the final screen is added afterwards only when it could be rendered,
//   - a failed screen render never replaces the last saved scrollback,
//   - for read, send and exit the change stays in memory when a save fails; the next successful save writes it,
//   - ids are random and checked against every id already in the journal.

import { randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { osc7CwdParser } from './osc7-cwd.js';
import { createProcCwdReader } from './proc-cwd.js';
import { dirname, isAbsolute, join } from 'node:path';
import { triageElsShellTab } from '../shell-runner/isolation-triage.js';
import { addPane, addTab, findPane, findWorkspace, journalIds, patchPane, upsertWorkspace } from './journal.js';
import { createSeatStatusClock, seatStatusOf, type ReportedSeat } from './seat-status.js';
import { boundTileScreen, loadTileFpsConfig } from './tile-fps.js';
import { emptyJournal, HOLDER_CONNECTION_LOST_REASON, paneAddress, type Pane, type PaneState, type SpaceJournal, type Tab, type Workspace } from './space.js';
import { paneStatus } from './pane-status.js';
import { tabBadge } from './tab-badge.js';
import type { Foreground } from './foreground.js';
import { inferredNewPaneSeat, paneSeat, seatOf, type NewPaneSeatIdentity } from './pane-seat-identity.js';
import { commandModel } from './agent-entry.js';
import type { AgentEventFrame } from '../agent-events/protocol.js';
import { resolveHandWorkRoots } from '../instance/work-root.js';
import type { SpawnParent } from './server-auth.js';
import { loadExitedPaneReapPolicy } from './exited-archive.js';
import type { WheelRoute } from '../pty-shell/registry.js';
import { grepScreens, type GrepHit } from './pane-grep.js';
import { readUnreadMailBadges, type UnreadMailBadge } from '../msg/msg-store.js';
import { masterRank, masterSortKey, readMasterTabsPolicy } from './master-tabs.js';
import { ELN_BUSY_SCREEN, elnApprovalPending } from './runtime-adapters/eln.js';
import { mapAgentEventToWorkerState, type ElsWorkerRegistryReporter } from '../nexus/worker-registry/els-report.js';
import type { UnifiedWorkerRegistry } from './worker-registry.js';
import { wrapText } from '../pty-shell/scrollback-reflow.js';
import {
  createPodTabUnifiedWorker,
  extractPodRunId,
  type PodTabStopHandler,
  type PodTabWorkerHandle,
  type PodWorkerRegistryMirror,
} from './pod-tab-worker.js';

export { checkUniqueSeat, shellExecsAgent } from './pane-seat-identity.js';

export type QueueAudit = (result: 'queued' | 'delivering' | 'delivered' | 'delivery-failed' | 'discarded', reason?: string) => boolean;

export interface ElsResult {
  readonly exitCode: 0 | 1 | 2;
  readonly message: string;
  /** Prepared popup send only: the text reached the PTY even though the focus request failed. */
  readonly sent?: true;
  readonly focus?: 'failed';
  readonly reason?: string;
  /** submitExisting only: false = refused before any byte reached the PTY · true = Enter was written (turn may not have started). */
  readonly wrote?: boolean;
  /** 보안 HOLD 수리(OP #129232): adopt-verify 답 전용 — challenge-HMAC 증명과 답하는 서버의 pid+시작시각(홀더가 검증). */
  readonly proof?: string;
  readonly serverPid?: number;
  readonly serverStart?: string;
  /** Client-observed transport status; answered does not imply the operation succeeded or was side-effect free. */
  readonly transport?:
    | { readonly outcome: 'answered' }
    | { readonly outcome: 'not-sent'; readonly reason: 'path' | 'connect' | 'timeout' | 'disconnect' }
    | { readonly outcome: 'unknown'; readonly reason: 'timeout' | 'disconnect' | 'malformed' };
  /** Accepted into an in-memory queue, not delivered; lost if the owner or pane exits. */
  readonly queued?: number;
  readonly screenState?: 'running' | 'exited' | 'unavailable';
}

/** A pane PTY as the owner sees it (src/pty-shell/registry.ts PtyHandle in the server). */
export interface ElsPty {
  readonly id: string;
  isAlive(): boolean;
  write(text: string): void;
  writeAll?(text: string): Promise<void>;
  bracketedPasteEnabled?(): boolean;
  /** The visible screen; `ansi: true` keeps colours/attributes as SGR sequences (the attach view paints them). */
  renderScreen(options?: { readonly ansi?: boolean; readonly scrollBack?: number; readonly anchor?: number; readonly view?: string }): Promise<string>;
  onExit(cb: () => void): void;
  /** DEMO-PANE-EXIT-VISIBLE: after exit — the exit code (null = signal/unknown) and a one-line reason. */
  exitInfo?(): { readonly code: number | null; readonly reason: string };
  /** PTY 출력 구독 — 등록부 어댑터 경유 (src/els/server.ts registryPty). */
  onOutput?(cb: (data: string) => void): { dispose(): void };
  /** Raw unmodified PTY output bytes before UTF-8 string decoding (preserves arbitrary byte sequences). */
  onRawOutput?(cb: (data: Buffer) => void): { dispose(): void };
  /** Fired when the backing PTY/holder cannot guarantee lossless raw byte delivery (e.g. legacy holder). */
  onRawGap?(cb: (reason: string) => void): { dispose(): void };
  /** Holder handshake has verified the process and supplied its PID. */
  onCwdReady?(cb: () => void): { dispose(): void };
  kill(): void;
  /** D1a: the PTY lives in an outside holder — release the connection without killing the child (a server stop keeps panes alive). */
  detach?(): void;
  /** Resize the terminal (SIGWINCH) — absent on a PTY that cannot be resized. */
  resize?(cols: number, rows: number): void;
  /** When the PTY last produced output (ms) — absent = not known (ELS-PANE-STATUS says unknown). */
  lastOutputAt?(): number | undefined;
  /** ELS-WHEEL-SCROLLBACK (OP #136704): true while this pane's emulator is on the alternate screen tracking its own mouse —
   *  a wheel there belongs to the pane program as bytes (the els scrollback lane is empty on an alternate screen). Absent = not known. */
  wheelPassthrough?(): boolean;
  /** ELS-WHEEL-HISTORY: where a wheel over this pane goes (the pane's own mouse report · ↑/↓ · els scrollback). Absent = host. */
  wheelRoute?(): WheelRoute;
  /** ELS-SCROLLUP-NO-SNAP: the emulator's history line address (lines ever scrolled off the top); undefined = not known
   *  (an older holder) — a scrolled view then keeps its offset from the bottom instead of its text. */
  historyLines?(view?: string): number | undefined;
  /** The shell's process id (ELS-PANE-AGENT-DETECT reads its terminal's foreground group); absent = not known. */
  readonly pid?: number;
  /** OS identity captured when the holder's PTY generation was bound. */
  readonly processBinding?: { readonly pid: number; readonly generation: string; readonly start: string };
  /** OP #128343(OP 승인 #128469): the surviving holder's proof of the pane token it carried into its child —
   *  adoption re-registration asks the holder over its 0700 socket; absent = no holder proof, no re-registration. */
  readonly credential?: (nonce: string) => Promise<string | undefined>;
}

export interface ElsCoreDeps {
  readonly gitLabels?: GitLabels;
  readonly load: () => SpaceJournal;
  readonly save: (journal: SpaceJournal) => void;
  /** `env` carries ELANOUS_ELS_WS (the server adds ELANOUS_ELS_SOCKET) so an eln started in the pane can report its children here. */
  readonly spawn: (command: readonly string[], cwd: string, title: string, env: Readonly<Record<string, string>>, parent?: SpawnParent, contractEnv?: Readonly<Record<string, string>>) => ElsPty;
  /** D1a: adopt a pane whose PTY an outside holder still owns after a restart; undefined = it is gone. */
  readonly reattach?: (pane: Pane) => ElsPty | undefined;
  /** SERVE-RESTART-KEEPS-LIVE-HOLDERS: does an outside holder still run this pane's PTY (meta · live child · socket)?
   *  A «connection lost» row whose holder answers yes is never reaped — its removal would let the orphan sweep end a live session. */
  readonly holderStillLive?: (paneId: string) => boolean;
  /** OP #128343(OP 승인 #128469): a closed pane's server-minted credential is revoked — the server forgets its pane token. */
  readonly onPaneClosed?: (paneId: string) => void;
  readonly onTabMoved?: (panes: readonly string[], workspace: string) => void;
  /** D1b: read (non-destructively) a reboot-orphaned pane's saved screen snapshot (holder's <paneId>.snap.json);
   *  returns the restored screen, or undefined when none remains. */
  readonly restoreScreen?: (paneId: string) => string | undefined;
  /** D1b: delete that snapshot — called only after the journal commit that records its screen succeeded. */
  readonly consumeScreenSnapshot?: (paneId: string) => void;
  /** Random id candidate; the core retries on a collision. */
  readonly randomId?: (prefix: string) => string;
  /** Clock for the queue settle time (tests). */
  readonly now?: () => number;
  /** Durable screen and identity archive; throws to leave the exited pane in the journal. */
  readonly archiveExited?: (pane: Pane) => string | void;
  /** Policy retention override (ms); absent = read from graphs/policies/els-exited-pane-reap.yaml (30 min). */
  readonly exitedRetentionMs?: number;
  /** Fired after an exited pane is archived and removed from the journal. */
  readonly onPaneReaped?: (pane: Pane, archivePath: string | undefined) => void;
  /**
   * Unread mail badges for the listed seats. ELS-SERVER-EVENT-HUB-NO-DB-POLL (OP #127680): listing badges come
   * from the injected memory-first state (the server wires the event-hub-backed one); the direct ledger read
   * stays the default so a bare core keeps working (absent = one synchronous read per listing).
   */
  readonly mailBadges?: (seats: readonly string[]) => ReadonlyMap<string, UnreadMailBadge | null>;
  /** JUD #39484 ③ — fired when a pane's live shell binding is dropped (exit, release or replacement). */
  readonly onPaneRelease?: (paneId: string) => void;
  readonly isCwdDirectory?: (path: string) => Promise<boolean>;
  /** Asynchronous shell PID fallback; injectable for deterministic race tests. */
  readonly procCwdReader?: { read(pid: number): Promise<string | undefined>; dispose(): void };
  /** ELS-POD-TAB: unified worker registry where Pod tabs (place.runtime=pod) register on open. */
  readonly workerRegistry?: UnifiedWorkerRegistry;
  /** ELS-POD-TAB: optional nexus WorkerRegistryStore mirror for Pod tabs. */
  readonly workerRegistryMirror?: PodWorkerRegistryMirror;
  /** ELS-POD-TAB: owner stop handler (routes verified runIds to harness stop) fired when a Pod tab stops/closes. */
  readonly onPodStop?: PodTabStopHandler;
  /** WORKER-UNIFY-E2E-ONE-REGISTRY: report pane spawn & state changes to Nexus /v1/workers (els-report path). */
  readonly workerReporter?: ElsWorkerRegistryReporter;
  /** Observable hook when workerReporter spawn/state write fails (fail-visible). */
  readonly onWorkerReportError?: (op: 'spawn' | 'state', paneId: string, error: Error) => void;
  /** CAPSULE-VISIBLE-IN-ELS-TAB: fired when a virtual (harness-child) spectator tab closes (detaches view, never stops capsule). */
  readonly onVirtualClosed?: (paneId: string) => void;
}

export interface ElsNewInput extends NewPaneSeatIdentity {
  readonly ws: string;
  readonly title?: string;
  /** Requester's role threaded straight from the server (JUD #39071: direct argument — no queue). */
  readonly parent?: SpawnParent;
  /** Server-verified creator, never sourced from request data. */
  readonly ownerSeat?: string;
  /** SHELL-ISOLATION-TRIAGE (§6-4): optional isolation/mode/sandbox/network/env forwarded to the shared decider. */
  readonly isolation?: unknown;
  readonly mode?: 'inline' | 'bg';
  readonly sandbox?: 'off' | 'auto' | 'strict';
  readonly network?: 'inherit' | 'off';
  readonly env?: Record<string, string>;
  readonly parentEnv?: NodeJS.ProcessEnv;
  /** Validated by the socket ingress. ELS adds its own pane identity at spawn. */
  readonly contractEnv?: Readonly<Record<string, string>>;
  readonly requiresSecret?: boolean;
}

// 출처: ids carry 8 random hex digits (32 bits); retrying this many times on a collision is enough for any journal
// this owner can hold (the registry caps live PTYs per process).
const ID_ATTEMPTS = 16;

// eln's own working line shows «Turn running» (Korean UI: «응답 중») while a turn is in flight; typing into the prompt then
// would interleave with it, so `do` waits (queues) instead. ELS-RUNTIME-ADAPTERS: the rule lives in the eln adapter.
export const BUSY_SCREEN = ELN_BUSY_SCREEN;
// Observed Claude/Codex working hint; limit to the status area, not scrollback.
const turnStarted = (screen: string): boolean => BUSY_SCREEN.test(screen) || /(?:esc|ctrl\+c) to interrupt/i.test(screen.split('\n').slice(-6).join('\n'));
// D10 (els-round1b-a110): a fast turn (mock provider, 0s) finishes before the first 100ms poll renders
// «Turn running», so the busy markers never appear — the fresh completion hint («✻ Worked for … · done …»)
// is then the only on-screen evidence the turn started. Absent before the submit, present after: started.
const TURN_DONE_HINT = /✻ Worked for/;
// A queued line is delivered at most this often per pane: right after a write the screen may not show «Turn running» yet.
const QUEUE_SETTLE_MS = 2_000;
const MAX_QUEUE = 20;
export const MAX_DO_CHARS = 8_000;
/** Plain (unbracketed) sends: CR, LF and every C0 control except TAB, and DEL, are not text (JUD-B #103319). */
const PLAIN_UNSAFE = /[\u0000-\u0008\u000a-\u001f\u007f]/;
/** Control characters (ESC, CR, NL, …) would let the sender drive the terminal instead of typing text. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;   // C0 + DEL + C1 (0x9b is a one-byte CSI)
export const clean = (value: string): string => value.replace(CONTROL, ' ').replace(/ {2,}/g, ' ').trim();
/** Any control in a send-text payload can leave an approval key behind after cleaning. */
const SEND_TEXT_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** The choice row is pinned to the visible bottom; a long command may scroll its title out of view (eln adapter's rule). */
export const hitlApprovalPending = elnApprovalPending;

// 출처: 내부 문서 `ELS-SIDETAB-SERVER` «attach» — a terminal grid outside these bounds is a client bug, not a size.
const MIN_COLS = 10;
const MAX_COLS = 500;
const MIN_ROWS = 3;
const MAX_ROWS = 200;
// 출처: 내부 문서 `ELS-SIDETAB-SERVER` «attach» — one `input` chunk is a paste, not a file (the socket line cap is 1 MB).
const MAX_INPUT_BYTES = 65_536;
export const EXITED_PANE_RETENTION_MS = 30 * 60_000;
export const DEFAULT_PANE_COLS = 80;
export const DEFAULT_PANE_ROWS = 24;

// ELS-POD-TAB (출처: seat-state/OP/orders/WORKER-MIGRATION-PHASE1-1119.md 45행): a pane whose foreground executable
// is kubectl is a Pod tab — this host's own els reads the pod's log stream through it (the credentials stay on this
// host), so its physical place is a pod runtime under the workspace's host, never another workspace or host. Runtime
// wrappers are skipped — the same executable-only rule as the tab emoji (#38438 review must[2]).
const PLACE_WRAPPERS = new Set(['bun', 'bunx', 'node', 'npm', 'npx', 'pnpm', 'yarn', 'deno']);
const podRuntime = (command: readonly string[]): boolean => {
  let at = 0;
  while (at + 1 < command.length && PLACE_WRAPPERS.has(command[at]!.split('/').pop() ?? command[at]!)) at++;
  return (command[at]?.split('/').pop() ?? '') === 'kubectl';
};

/** ELS-POD-TAB: a pod pane's control inbox keeps at most this many memos (the newest) — the journal validates the same bound. */
const POD_INBOX_MAX = 32;

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** DEMO-PANE-EXIT-VISIBLE: the last ≤ 5 non-empty lines of an exited pane's final screen (each ≤ 200 chars). */
export function paneExitTail(screen: string): string[] {
  return screen.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim().length > 0 && !/^\[screen \d+x\d+ cursor=/.test(line)).slice(-5).map((line) => line.slice(0, 200));
}

export function createElsCore(deps: ElsCoreDeps) {
  const gitLabels = deps.gitLabels ?? gitLabelsOf();
  const randomId = deps.randomId ?? ((prefix: string) => `${prefix}${randomBytes(4).toString('hex')}`);
  let journal: SpaceJournal = emptyJournal();
  const ptys = new Map<string, ElsPty>();
  const podWorkers = new Map<string, PodTabWorkerHandle>();
  const virtualOutputListeners = new Map<string, Set<(data: string) => void>>();
  const notifyVirtualOutput = (paneId: string, text: string): void => {
    const subs = virtualOutputListeners.get(paneId);
    if (!subs) return;
    for (const cb of [...subs]) { try { cb(text); } catch { /* ignore listener failure */ } }
  };
  const stoppedPodPanes = new Set<string>();
  const invokePodStop = (pane: Pane, reason?: string): void => {
    if (pane.place?.runtime !== 'pod' || stoppedPodPanes.has(pane.id)) return;
    stoppedPodPanes.add(pane.id);
    if (!deps.onPodStop) return;
    const podPlace = { host: pane.place.host, runtime: 'pod' as const };
    try {
      void Promise.resolve(deps.onPodStop({
        paneId: pane.id,
        runId: extractPodRunId(pane.command),
        command: pane.command,
        place: podPlace,
        ...(reason !== undefined ? { reason } : {}),
      })).catch(() => { /* pod stop hook failure must not break pane close */ });
    } catch { /* pod stop hook failure must not break pane close */ }
  };
  let closePaneRef: ((ref: string, reason?: string) => ElsResult) | undefined;
  // Recomputed only at restore, never on the input or listing paths.
  const unavailableCwds = new Map<string, string>();
  const unavailableScreen = (pane: Pane): string => {
    const reason = unavailableCwds.get(pane.id);
    return reason ? `${reason}\n${pane.scrollback}` : pane.scrollback;
  };
  const cwdSubscriptions = new Map<string, { dispose(): void; end(): void; checkpoint(): void; foregroundChanged(): void }>();
  // Foreground cwd is ephemeral: the saved shell/OSC cwd remains the restore authority.
  const foregroundCwds = new Map<string, string>();
  const procCwdReader = deps.procCwdReader ?? createProcCwdReader();
  const builds = new Map<string, { sha: string; seen: number; version?: string; stamp?: string }>();
  const now = deps.now ?? Date.now;
  /** ELS-PANE-AGENT-DETECT: what each live pane runs in its foreground now (refreshed by the server). */
  const foregrounds = new Map<string, Foreground>();
  // SEAT-STATE-ENUM: `seat` = the last code report of the current state (cleared by a turn boundary or a v1 state word).
  const agentTurns = new Map<string, { sid: string; seq: number; state: PaneState | undefined; turnId: string | undefined; old: Set<string>;
    seat?: ReportedSeat; waitingInput?: boolean; model?: string; turnsDone?: number }>();
  const seatClock = createSeatStatusClock(() => now());
  // Recent PTY output is the activity signal for external agent CLIs (30 seconds).
  const AGENT_OUTPUT_ACTIVE_MS = 30_000;
  /** `do` lines waiting for a pane whose turn is running (memory only: a restart drops them). */
  const queues = new Map<string, { from: string; text: string; typed?: boolean; audit?: QueueAudit; validate?: () => Promise<boolean> }[]>();
  const lastDelivery = new Map<string, number>();
  const rawInputVersion = new Map<string, number>();
  // ELS-TILE-FPS-SOAK: bounded per-pane tile-frame cache + in-flight deduplication so 12-pane 1 MB/s bursts stay
  // within the ELS-LIGHTWEIGHT CPU (<5%) and RSS (≤50MB) budgets; entries are deleted on pane exit/close.
  const tileFpsPolicy = loadTileFpsConfig().tileFps;
  const tileFrameCache = new Map<string, { screen: string; renderedAt: number; outputAt: number | undefined }>();
  const tileFrameInFlight = new Map<string, Promise<ElsResult>>();
  const dropTileCache = (paneId: string): void => {
    tileFrameCache.delete(paneId);
    tileFrameInFlight.delete(paneId);
  };
  // LOOP-TAB-TALK (CEO 12-01 09:5x «루프 에이전트를 표시하는 탭에서 발화»): who wrote the pane's newest bytes — the owner's
  // attach stream (a person at the keyboard · `personInput`) or any machine lane (send · do · send-keys · a pane-credential
  // attach). `status` reports both clocks, so a program in the pane (the loop-agent view) can tell a person's Enter from a
  // machine's before it speaks for the person. Memory only: a restart starts both at «never».
  const openedAt = new Map<string, number>();
  const attachedViews = new Map<string, Set<object>>();
  const personKeyAt = new Map<string, number>();
  const popupControllers = new Map<string, string>();
  const popupInputRefused: ElsResult = { exitCode: 1, message: 'Use els term send to prepare popup terminal input, or take control to type.' };
  const machineInputAt = new Map<string, number>();
  const markMachine = (paneId: string): void => { machineInputAt.set(paneId, now()); };
  // A screen can change while the final authorization performs asynchronous OS checks.
  const finalAuthorization = async (pty: ElsPty, validate?: () => Promise<boolean>) => {
    let changed = false;
    let subscription: { dispose(): void } | undefined;
    try {
      subscription = pty.onOutput?.(() => { changed = true; });
      const allowed = !validate || await validate().catch(() => false);
      return { allowed, changed };
    } catch { return { allowed: false, changed: true }; }
    finally { subscription?.dispose(); }
  };

  const tuiNeedsPaste = (pane: Pane, pty: ElsPty, screen?: string): boolean =>
    pty.bracketedPasteEnabled?.() !== true && (
      foregrounds.get(pane.id)?.kind === 'eln'
      || pane.command.some((part, at) => part === '--tui' && pane.command[at + 1] === 'next')
      || screen?.split('\n').slice(0, 4).some(line => line.trim() === 'elanous') === true
    );
  const machineInputRefusal = async (pane: Pane, pty: ElsPty, refuseBusy = false): Promise<string | undefined> => {
    try {
      const screen = await pty.renderScreen();
      if (hitlApprovalPending(screen)) return 'HITL approval pending; use an authenticated human attach key';
      if (tuiNeedsPaste(pane, pty, screen)) return 'TUI paste mode not confirmed; machine input denied';
      if (refuseBusy && turnStarted(screen)) return 'turn running; use the queued seat input path';
      return undefined;
    }
    catch { return 'cannot inspect the pane before machine input'; }
  };
  // A paste is one semantic key in Next TUI. The approval handler ignores paste keys, even if
  // the panel opens between our screen inspection and the PTY write. A following Enter is safe:
  // on an approval panel it chooses the default N, while at the composer it submits the text.
  const machinePaste = (pane: Pane, pty: ElsPty, text: string, enter: boolean): string => {
    const pasteMode = pty.bracketedPasteEnabled?.() === true;
    // A shell can turn into Next TUI after the last screen inspection. Without a paste
    // envelope, an approval letter would become a raw key at the new panel.
    if (!pasteMode && (tuiNeedsPaste(pane, pty) || /[yY]/.test(text))) throw new Error('safe paste mode not confirmed for approval letter; machine input denied');
    return pasteMode && text
      ? `\x1b[200~${text}\x1b[201~${enter ? '\r' : ''}`
      : `${text}${enter ? '\r' : ''}`;
  };

  /** ELS-TAB-STATE-BADGE: when this server first knew each pane — the «last event» of a pane that never printed or got a `do`. */
  const firstSeen = new Map<string, number>();
  /** The terminal size an attached client last asked for (default 80x24). */
  const sizes = new Map<string, { cols: number; rows: number }>();
  /** Panes whose drain step is in flight: one stuck render stops only that pane's queue, never the others'. */
  const draining = new Set<string>();
  /** One `do` at a time per pane: the busy check and the delivery (or enqueue) are one step, in arrival order. */
  const doLocks = new Map<string, Promise<unknown>>();
  const serialized = <T>(paneId: string, work: () => Promise<T>): Promise<T> => {
    const previous = doLocks.get(paneId);
    const run = previous ? previous.then(work, work) : work();
    const tail = run.catch(() => undefined);
    doLocks.set(paneId, tail);
    void tail.then(() => { if (doLocks.get(paneId) === tail) doLocks.delete(paneId); });
    return run;
  };

  // ELS-DESKTOP-SIDETAB-SUBSCRIBE: a subscriber (the `subscribe` op) is told that the list may have changed; it re-reads `list()`.
  const changeListeners = new Set<() => void>();
  const notifyChange = (): void => { for (const listener of [...changeListeners]) { try { listener(); } catch { /* a listener never breaks a mutation */ } } };

  let journalDirty = false;
  let journalRetry: ReturnType<typeof setTimeout> | undefined;
  let journalRetryDelay = 250;
  const flushJournal = (): string | undefined => {
    if (!journalDirty) return undefined;
    try { deps.save(journal); journalDirty = false; journalRetryDelay = 250; return undefined; }
    catch (error) { return message(error); }
  };
  const retryJournal = (): void => {
    if (!journalDirty || journalRetry) return;
    journalRetry = setTimeout(() => {
      journalRetry = undefined;
      if (flushJournal()) { journalRetryDelay = Math.min(journalRetryDelay * 2, 5_000); retryJournal(); }
    }, journalRetryDelay);
    journalRetry.unref?.();
  };

  // Immediate failures restart the timer without increasing backoff; only timed retries back off.
  const flushJournalNow = (): string | undefined => {
    if (journalRetry) clearTimeout(journalRetry);
    journalRetry = undefined;
    const error = flushJournal();
    if (error) retryJournal();
    return error;
  };

  /** Save `next`, then make it the truth. A failed save leaves memory and the file as they were (used by `new`). */
  const commit = (next: SpaceJournal): void => {
    deps.save(next);
    if (journalRetry) clearTimeout(journalRetry);
    journalRetry = undefined;
    journalRetryDelay = 250;
    journalDirty = false;
    journal = next;
    notifyChange();
  };
  /** Make `next` the truth, then save it. A failed save is reported; memory keeps the change for the next save. */
  const persist = (next: SpaceJournal): string | undefined => {
    journal = next;
    notifyChange();
    journalDirty = true;
    return flushJournalNow();
  };

  const freshId = (prefix: string, taken: Set<string>): string => {
    for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
      const candidate = randomId(prefix);
      if (!taken.has(candidate)) { taken.add(candidate); return candidate; }
    }
    throw new Error(`could not find a free ${prefix} id`);
  };

  /** Apply a patch only while the pane is still the live one it was for (same PTY, not exited). */
  const patchLive = (paneId: string, ptyId: string, patch: Partial<Pane>): string | undefined => {
    const pane = journal.panes.find((row) => row.id === paneId);
    if (!pane || pane.state === 'exited' || pane.ptyId !== ptyId) return undefined;
    return persist(patchPane(journal, paneId, patch));
  };

  // Output schedules bounded, single-flight observations; OSC wins over a concurrent lookup.
  const watchCwd = (paneId: string, pty: ElsPty): void => {
    cwdSubscriptions.get(paneId)?.dispose();
    let version = 0;
    let hasOsc = journal.panes.find(row => row.id === paneId)?.cwdOsc7 === true;
    let oscBusy = false;
    const oscQueue: string[] = [...(journal.panes.find(row => row.id === paneId)?.cwdOscPending ?? [])];
    let validatingCwd: string | undefined;
    let oscSaturated = false;
    let exiting = false;
    let validationGeneration = 0;
    let validationTimer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let inFlight = false;
    let needsRead = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = (cwd: string, osc = false) => {
      const pane = journal.panes.find((row) => row.id === paneId);
      if (!active || !pane) return;
      if (pane.cwd === cwd && (!osc || (pane.cwdOsc7 && !pane.cwdOscPending))) {
        // A repeated observation is also an opportunity to persist a previously failed save.
        // It does not change the journal or send a duplicate change notification.
        if (journalDirty) flushJournalNow();
        return;
      }
      const patch = { cwd, ...(osc ? { cwdOsc7: true as const, ...(oscQueue.length === 0 ? { cwdOscPending: undefined } : {}) } : {}) };
      if (exiting) {
        // Only this watch's already-observed OSC may update the tombstone, never its state/screen.
        if (pane.state === 'exited' && !ptys.has(paneId)) persist(patchPane(journal, paneId, patch));
      } else if (livePty(pane) === pty) patchLive(paneId, pty.id, patch);
    };
    const schedule = () => {
      if (!pty.pid || !active || exiting || hasOsc) return;
      needsRead = true;
      if (timer || inFlight || oscBusy) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!active || oscBusy) return;
        needsRead = false;
        inFlight = true;
        const observedVersion = version;
        void procCwdReader.read(pty.pid!).then(cwd => {
          if (active && !hasOsc && !oscBusy && version === observedVersion && cwd && isAbsolute(cwd) && !cwd.includes('\0')) apply(cwd);
        }).catch(() => { /* process disappeared or observation failed */ }).finally(() => {
          inFlight = false;
          if (needsRead) schedule();
        });
      }, 100);
      timer.unref?.();
    };
    const validateOsc = () => {
      if (!active || oscBusy || oscQueue.length === 0) return;
      const cwd = oscQueue.shift()!;
      validatingCwd = cwd;
      oscBusy = true;
      const generation = ++validationGeneration;
      const finish = (valid: boolean) => {
        if (!active || generation !== validationGeneration) return;
        validationGeneration++;
        if (validationTimer) clearTimeout(validationTimer);
        validationTimer = undefined;
        oscBusy = false;
        validatingCwd = undefined;
        if (valid) {
          // Authority is established only after validation, before publishing its cwd.
          if (!hasOsc && !exiting) patchLive(paneId, pty.id, { cwdOsc7: true, cwdOscPending: [cwd] });
          hasOsc = true; needsRead = false; apply(cwd, true);
        }
        else needsRead = true;
        if (oscQueue.length) validateOsc();
        else {
          const saturated = oscSaturated;
          oscSaturated = false;
          const pane = journal.panes.find(row => row.id === paneId);
          if (pane?.cwdOscPending) persist(patchPane(journal, paneId, { cwdOscPending: undefined }));
          if (exiting) unwatchCwd(paneId);
          // OP #129939: a saturated batch with no valid candidate retains the prior cwd.
          else if (needsRead && !saturated) schedule();
        }
      };
      validationTimer = setTimeout(() => finish(false), 1000);
      validationTimer.unref?.();
      const validate = deps.isCwdDirectory ?? (async (path: string) => (await stat(path)).isDirectory());
      try { void Promise.resolve(validate(cwd)).then(finish, () => finish(false)); }
      catch { finish(false); }
    };
    const reportOsc = (cwd: string) => {
      version++;
      // A syntactically valid report is not authoritative until its directory is verified.
      // Bound pending work while retaining the most recent candidates in order.
      // An invalid newest report must not overwrite the preceding candidate.
      if (oscQueue.length >= 64) {
        oscQueue.shift();
        if (!oscSaturated) {
          oscSaturated = true;
          process.stderr.write(`els: ${paneId} osc-saturated\n`);
        }
      }
      oscQueue.push(cwd);
      if (timer) { clearTimeout(timer); timer = undefined; }
      validateOsc();
    };
    let foregroundGeneration = 0;
    const foregroundChanged = () => {
      const fg = foregrounds.get(paneId);
      const generation = ++foregroundGeneration;
      if (!fg || fg.kind === 'shell' || fg.pid === pty.pid || fg.pid <= 0) {
        if (foregroundCwds.delete(paneId)) notifyChange();
        return;
      }
      // Only the foreground group leader, never an arbitrary descendant/helper.
      void procCwdReader.read(fg.pid).then(cwd => {
        if (!active || exiting || generation !== foregroundGeneration || foregrounds.get(paneId)?.pid !== fg.pid) return;
        if (!cwd || !isAbsolute(cwd) || cwd.includes('\0')) return;
        if (foregroundCwds.get(paneId) !== cwd) { foregroundCwds.set(paneId, cwd); notifyChange(); }
      }).catch(() => { /* preserve the last observation until the foreground changes */ });
    };
    const parse = osc7CwdParser(reportOsc);
    try {
      const subscription = pty.onOutput?.(chunk => {
        // Every output can indicate a cwd change, not only a complete OSC report.
        // Only an OSC report invalidates an in-flight proc observation.
        const before = version;
        parse(chunk);
        if (version === before) schedule();
      });
      const readySubscription = pty.onCwdReady?.(() => schedule());
      cwdSubscriptions.set(paneId, {
        foregroundChanged,
        checkpoint: () => {
          const pending = [...(validatingCwd === undefined ? [] : [validatingCwd]), ...oscQueue];
          if (pending.length) persist(patchPane(journal, paneId, { cwdOscPending: pending }));
        },
        end: () => {
          exiting = true;
          if (timer) clearTimeout(timer);
          subscription?.dispose();
          readySubscription?.dispose();
          if (!oscBusy && oscQueue.length === 0) unwatchCwd(paneId);
        },
        dispose: () => { active = false; if (timer) clearTimeout(timer); if (validationTimer) clearTimeout(validationTimer); validationGeneration++; oscQueue.length = 0; subscription?.dispose(); readySubscription?.dispose(); },
      });
      if (oscQueue.length) validateOsc();
      else schedule();
    } catch (error) { active = false; process.stderr.write(`els: cwd subscription of ${paneId} failed: ${message(error)}\n`); }
  };
  const unwatchCwd = (paneId: string): void => {
    cwdSubscriptions.get(paneId)?.dispose();
    cwdSubscriptions.delete(paneId);
    foregroundCwds.delete(paneId);
  };

  const discardQueue = (paneId: string, reason: string): void => {
    const queue = queues.get(paneId);
    queues.delete(paneId);
    for (const item of queue ?? []) item.audit?.('discarded', reason);
  };

  /** The pane's PTY ended: record `exited` now (once). Returns false when this exit is not the pane's live PTY. */
  const reportWorkerSpawnSafe = (pane: Pane, ws: Workspace): void => {
    if (!deps.workerReporter) return;
    try {
      deps.workerReporter.reportSpawn({
        paneId: pane.id,
        eventId: null,
        kind: pane.place?.runtime === 'pod' ? 'cli' : 'pane-agent',
        goal: pane.title,
        host: ws.host && ws.host !== 'local' ? ws.host : null,
        owner: pane.ownerSeat ?? pane.seatIdentity ?? null,
        parentPane: pane.parentPane ?? null,
      });
    } catch (error) {
      deps.onWorkerReportError?.('spawn', pane.id, error instanceof Error ? error : new Error(String(error)));
    }
  };
  const reportWorkerStateSafe = (paneId: string, eventId: string | null, state: string): void => {
    if (!deps.workerReporter) return;
    try {
      deps.workerReporter.reportState({ paneId, eventId, state });
    } catch (error) {
      deps.onWorkerReportError?.('state', paneId, error instanceof Error ? error : new Error(String(error)));
    }
  };

  // Explicit removal ends the worker like journal reconciliation. An earlier PTY exit owns its outcome.
  const reportWorkerClose = (pane: Pane): void => {
    // A closed pod tab is a cancellation of that worker, not a finish (DIRECTOR 12-22 17:53 · #50186).
    if (pane.state !== 'exited') reportWorkerStateSafe(pane.id, null, pane.place?.runtime === 'pod' ? 'failed' : 'done');
  };

  const recordExit = (paneId: string, ptyId: string, pty: ElsPty): boolean => {
    if (ptys.get(paneId) !== pty) return false;
    cwdSubscriptions.get(paneId)?.end();
    ptys.delete(paneId);
    popupControllers.delete(paneId);
    dropTileCache(paneId);
    builds.delete(paneId);
    discardQueue(paneId, 'pane exited');
    const pane = journal.panes.find((row) => row.id === paneId);
    if (!pane || pane.state === 'exited' || pane.ptyId !== ptyId) return false;
    let info: { code: number | null; reason: string } | undefined;
    try { info = pty.exitInfo?.(); } catch { info = undefined; }
    const saveError = persist(patchPane(journal, paneId, { state: 'exited', ptyId: '', exitedAt: now(),
      ...(info ? { exitCode: info.code, exitReason: info.reason } : {}) }));
    if (saveError) process.stderr.write(`els: exit of ${paneId} not saved yet: ${saveError}\n`);
    reportWorkerStateSafe(paneId, null, info?.code != null && info.code !== 0 ? 'failed' : 'done');
    return true;
  };
  const pendingExitScreens = new Map<string, Promise<void>>();
  /** The final screen of an exited pane, once rendered. A failed render keeps the saved scrollback. */
  const recordFinalScreen = (paneId: string, screen: string): void => {
    const pane = journal.panes.find((row) => row.id === paneId);
    if (!pane || pane.state !== 'exited') return;
    const exitTail = paneExitTail(screen);
    const saveError = persist(patchPane(journal, paneId, { scrollback: screen, exitTail }));
    if (saveError) process.stderr.write(`els: final screen of ${paneId} not saved yet: ${saveError}\n`);
    // DEMO-PANE-EXIT-VISIBLE: every exit leaves one line in the server log — code, reason and the last screen lines.
    process.stderr.write(`els: pane ${paneId} (${pane.title}) exited · ${pane.exitReason ?? 'exit code unknown'}${exitTail.length ? ` · last: ${exitTail.join(' ⏎ ')}` : ' · no output'}\n`);
  };

  const captureFinalScreen = (paneId: string, pty: ElsPty): void => {
    const pending = pty.renderScreen().then(
      screen => recordFinalScreen(paneId, screen),
      () => { /* keep the saved scrollback */ },
    ).finally(() => pendingExitScreens.delete(paneId));
    pendingExitScreens.set(paneId, pending);
  };

  const livePty = (pane: Pane): ElsPty | undefined => {
    const pty = ptys.get(pane.id);
    return pty && pane.state !== 'exited' && pane.ptyId === pty.id && pty.isAlive() ? pty : undefined;
  };

  const readPaneScreen = async (pane: Pane, pty: ElsPty | undefined, ansi: boolean): Promise<ElsResult> => {
    if (!pty) return { exitCode: 0, message: unavailableScreen(pane), screenState: pane.state === 'exited' ? 'exited' : 'unavailable' };
    try { return { exitCode: 0, message: await pty.renderScreen(ansi ? { ansi: true } : undefined), screenState: 'running' }; }
    catch (error) { return { exitCode: 1, message: `els read: cannot render ${pane.id}: ${message(error)}` }; }
  };

  const resolve = (ref: string): { pane: Pane; tab: Tab; ws: Workspace } | undefined => {
    const pane = findPane(journal, ref);
    const tab = pane ? journal.tabs.find((row) => row.id === pane.tabId) : undefined;
    const ws = tab ? journal.workspaces.find((row) => row.id === tab.workspaceId) : undefined;
    return pane && tab && ws ? { pane, tab, ws } : undefined;
  };

  /**
   * HAND-NAME-NEUTRAL-DYNAMIC ①: a verified pane's own `meta { title }` becomes its tab's label — only for a seat pane that is
   * the tab's one pane and only when the title starts with that seat's id (a pane names itself, never another seat).
   * Unchanged label = no journal write.
   */
  const applySelfTitle = (ref: string, title: string): void => {
    const found = resolve(ref);
    if (!found) return;
    const seat = (found.pane.seatIdentity ?? seatOf(found.pane.cwd) ?? '').toUpperCase();
    const name = clean(title);
    if (!seat || !(name === seat || name.startsWith(`${seat} · `))) return;
    if (journal.panes.filter((row) => row.tabId === found.tab.id).length !== 1 || found.tab.label === name) return;
    try { commit({ ...journal, tabs: journal.tabs.map((row) => row.id === found.tab.id ? { ...row, label: name } : row) }); }
    catch { /* fail-soft: the previous label stays */ }
  };

  const deliver = (pane: Pane, pty: ElsPty, from: string, text: string): ElsResult => {
    try { pty.write(machinePaste(pane, pty, `⇢ ${from} · ${text}`, true)); }
    catch (error) { return { exitCode: 1, message: `els do: ${message(error)}` }; }
    lastDelivery.set(pane.id, now());
    markMachine(pane.id);
    const saveError = patchLive(pane.id, pty.id, { state: 'working' });
    return { exitCode: 0, message: `els do: ${pane.id} delivered ${text.length} chars from ${from}${saveError ? ` (state not saved: ${saveError})` : ''}` };
  };
  /** OP #17 OP-DIRECT-SEAT-INPUT: a typed line without the «⇢» marker — the pane sees it as if the person at
   *  the keyboard typed it and pressed Enter. Same one-line, no-control-characters rules as `do`. */
  const deliverTyped = (pane: Pane, pty: ElsPty, text: string): ElsResult => {
    try { pty.write(machinePaste(pane, pty, text, true)); }
    catch (error) { return { exitCode: 1, message: `els input: ${message(error)}` }; }
    lastDelivery.set(pane.id, now());
    markMachine(pane.id);
    const saveError = patchLive(pane.id, pty.id, { state: 'working' });
    return { exitCode: 0, message: `els input: ${pane.id} typed ${text.length} chars${saveError ? ` (state not saved: ${saveError})` : ''}` };
  };

  /** Deliver the next waiting line of one pane when its screen is idle. At most one step per pane in flight. */
  const drainPane = async (paneId: string): Promise<void> => {
    if (draining.has(paneId)) return;
    draining.add(paneId);
    try {
      await serialized(paneId, async () => {
      const pane = journal.panes.find((row) => row.id === paneId);
      const pty = pane ? livePty(pane) : undefined;
      if (!pane || !pty) { discardQueue(paneId, 'pane unavailable'); return; }
      if (now() - (lastDelivery.get(paneId) ?? -Infinity) < QUEUE_SETTLE_MS) return;
      const inputVersion = rawInputVersion.get(paneId) ?? 0;
      let busy: boolean;
      try { const screen = await pty.renderScreen(); busy = BUSY_SCREEN.test(screen) || hitlApprovalPending(screen); } catch { return; }
      if ((rawInputVersion.get(paneId) ?? 0) !== inputVersion) return;
      const queue = queues.get(paneId);
      if (busy || !queue || !livePty(pane)) return;
      const [next, ...rest] = queue;
      if (rest.length) queues.set(paneId, rest); else queues.delete(paneId);
      if (next) {
        if (next.validate && !(await next.validate().catch(() => false))) {
          next.audit?.('discarded', 'authorization changed');
          return;
        }
        // Authorization can await OS lookups while the target starts a turn on its own.
        // A stale idle snapshot must never authorize delivery; failed rendering defers too.
        let stillIdle = false;
        try { const screen = await pty.renderScreen(); stillIdle = !BUSY_SCREEN.test(screen) && !hitlApprovalPending(screen); } catch { /* defer */ }
        const current = journal.panes.find((row) => row.id === paneId);
        if (!current || livePty(current) !== pty) {
          next.audit?.('discarded', 'pane ended before delivery');
          return;
        }
        if (!stillIdle || (rawInputVersion.get(paneId) ?? 0) !== inputVersion) {
          queues.set(paneId, [next, ...(queues.get(paneId) ?? [])]);
          return;
        }
        const final = await finalAuthorization(pty, next.validate);
        if (!final.allowed) {
          next.audit?.('discarded', 'authorization changed');
          return;
        }
        if (final.changed || livePty(current) !== pty || (rawInputVersion.get(paneId) ?? 0) !== inputVersion) {
          queues.set(paneId, [next, ...(queues.get(paneId) ?? [])]);
          return;
        }
        if (next.audit && !next.audit('delivering')) {
          next.audit('discarded', 'delivery intent audit failed');
          return;
        }
        const result = next.typed ? deliverTyped(pane, pty, next.text) : deliver(pane, pty, next.from, next.text);
        next.audit?.(result.exitCode === 0 ? 'delivered' : 'delivery-failed', result.exitCode === 0 ? undefined : 'pty write failed');
        if (result.exitCode !== 0) process.stderr.write(`${result.message}\n`);
      }
      });
    } finally { draining.delete(paneId); }
  };

  // A seat path is stronger evidence than the user-editable workspace name.
  // Name-only OP remains a legacy fallback when no seat-root workspace exists.
  const coordinatorOf = (): Workspace | undefined =>
    journal.workspaces.find(ws => ws.role === 'coordinator')
    ?? journal.workspaces.find(ws => /(?:^|\/)seats\/OP\/?$/.test(ws.rootCwd))
    ?? journal.workspaces.find(ws => ws.name === 'OP');

  const coreApi = {
    /**
     * Load the journal once. A pane whose PTY an outside holder still owns is adopted as it is (D1a); the panes
     * without one lose their PTY: ptyId is cleared and a live state becomes idle (exited stays exited); cwd,
     * command and scrollback stay. Returns a refusal when the journal cannot be read or the restart state cannot
     * be saved — the file is never replaced by an empty one.
     */
    start(): ElsResult | undefined {
      let loaded: SpaceJournal;
      try { loaded = deps.load(); } catch (error) { return { exitCode: 1, message: `els serve: ${message(error)}` }; }
      const gone = new Set(loaded.panes.filter((pane) => pane.kind === 'harness-child').map((pane) => pane.tabId));
      const kept: SpaceJournal = gone.size === 0 ? loaded : { ...loaded, tabs: loaded.tabs.filter((tab) => !gone.has(tab.id)),
        panes: loaded.panes.filter((pane) => pane.kind !== 'harness-child') };
      // D1b: panes the reboot ended with a saved screen. The screen goes into the same journal commit that marks
      // the pane exited; the snapshot files are consumed only after that commit succeeded, so a failed save
      // leaves the original on disk and the next start recovers the same screen.
      const consumable: string[] = [];
      // A restore that returns undefined, an empty screen or throws did not apply anything: never consumed.
      const safeRestore = (paneId: string): string | undefined => {
        try { const screen = deps.restoreScreen?.(paneId); return screen === undefined || screen === '' ? undefined : screen; } catch { return undefined; }
      };
      const adoptLive = (pane: Pane, adopted: ElsPty, state: PaneState): Pane => {
        ptys.set(pane.id, adopted); openedAt.set(pane.id, now());
        const adoptedId = adopted.id;
        adopted.onExit(() => {
          if (!recordExit(pane.id, adoptedId, adopted)) return;
          try { deps.onPaneRelease?.(pane.id); } catch { /* release hook must not break exit recording */ }
          captureFinalScreen(pane.id, adopted);
        });
        return { ...pane, ptyId: adoptedId, state };
      };
      const restarted: SpaceJournal = { ...kept, panes: kept.panes.map((pane) => {
        // SERVE-RESTART-KEEPS-LIVE-HOLDERS (12-08 13:31): a pane recorded «holder connection lost» was judged by the
        // server losing its line, not by the holder reporting an exit — a stalled boot did that to 12 live seat panes
        // while their holders and sessions ran on. The next start asks the holder once more: a holder that still
        // answers the full identity handshake (meta · live PTY child · generation nonce · process start) is adopted
        // back as a live pane; anything else stays exited exactly as recorded.
        if (pane.state === 'exited' && pane.ptyId === '' && pane.exitReason === HOLDER_CONNECTION_LOST_REASON) {
          const revived = deps.reattach?.(pane);
          if (revived) {
            const { exitedAt: _exitedAt, exitCode: _exitCode, exitReason: _exitReason, exitTail: _exitTail, ...live } = pane;
            return adoptLive(live, revived, 'idle');
          }
        }
        if (pane.ptyId === '') {
          // D1b: a pane that already has no PTY may still have the holder's screen file. When the journal holds a
          // recorded screen the file is only a leftover — dropped after the commit. When the recorded screen is empty
          // (an adopted holder that never answered: its exit carried no final screen) the file is the only copy, so
          // it is applied into the scrollback in this commit and consumed only after that commit succeeded.
          // Consume only after applied: an undefined / empty / throwing restore (a transient read error) is "not
          // applied" — the file stays and the next start retries.
          if (pane.scrollback !== '') { consumable.push(pane.id); return pane; }
          const saved = safeRestore(pane.id);
          if (saved === undefined) return pane;
          consumable.push(pane.id);
          return { ...pane, scrollback: saved };
        }
        // D1a: a pane whose PTY an outside holder still owns is adopted as it is (ptyId and state intact); without
        // a holder — or with a dead one — the pane loses its PTY exactly as before.
        const adopted = pane.state === 'exited' ? undefined : deps.reattach?.(pane);
        if (!adopted) {
          // D1b: no holder answers and no meta remains (a reboot took the holder away). For a live pane the
          // snapshot is its last screen — the pane ended with the reboot and shows it; for an already exited
          // pane the recorded final screen stays and the stale file is dropped (after the commit).
          const restored = safeRestore(pane.id);
          if (restored !== undefined) {
            consumable.push(pane.id);
            if (pane.state !== 'exited') return { ...pane, ptyId: '', state: 'exited', scrollback: restored };
          }
          return { ...pane, ptyId: '', state: pane.state === 'exited' ? 'exited' : 'idle' };
        }
        return adoptLive(pane, adopted, pane.state);
      }) };
      const aged: SpaceJournal = { ...restarted, panes: restarted.panes.map((pane) =>
        pane.state === 'exited' && pane.exitedAt === undefined ? { ...pane, exitedAt: now() } : pane) };
      try {
        if (gone.size > 0 || aged.panes.some((pane, index) => pane !== kept.panes[index])) commit(aged);
        else journal = aged;
      } catch (error) {
        for (const [paneId, pty] of ptys) { unwatchCwd(paneId); try { pty.detach?.(); } catch { /* already gone */ } }
        ptys.clear();
        return { exitCode: 1, message: `els serve: cannot save the journal: ${message(error)}` };
      }
      unavailableCwds.clear();
      for (const pane of journal.panes) {
        // A running holder remains authoritative even if its directory was subsequently removed.
        if (pane.kind !== 'pty' || pane.restore !== 'cwd' || pane.state === 'exited' || ptys.has(pane.id)) continue;
        try {
          if (!statSync(pane.cwd).isDirectory()) unavailableCwds.set(pane.id, `Pane unavailable: cwd is not a directory: ${pane.cwd}`);
        } catch (error) {
          unavailableCwds.set(pane.id, `Pane unavailable: cannot access cwd ${pane.cwd}: ${message(error)}`);
        }
      }
      for (const [paneId, pty] of ptys) watchCwd(paneId, pty);
      // D1b: the journal holds the screens — only now are the snapshot files consumed.
      for (const paneId of consumable) {
        try { deps.consumeScreenSnapshot?.(paneId); } catch { /* a leftover file is harmless; the pane is exited */ }
      }
      return undefined;
    },

    /** List panes currently in exited state with no live PTY attached. */
    exitedPanes(): readonly Pane[] {
      return journal.panes.filter((pane) => pane.state === 'exited' && !ptys.has(pane.id));
    },

    /** Reap one pane by id: refuses live panes, archives original screen before removal, and updates worker registry. */
    reapPane(paneId: string, options?: { readonly retentionMs?: number; readonly ignoreRetention?: boolean }): {
      readonly ok: boolean;
      readonly exitCode: number;
      readonly paneId: string;
      readonly refused?: 'live' | 'retention' | 'unknown' | 'no-archive' | 'archive-failed';
      readonly archivePath?: string;
      readonly message: string;
    } {
      const pane = findPane(journal, paneId);
      if (!pane) return { ok: false, exitCode: 1, paneId, refused: 'unknown', message: `els reap: unknown pane ${paneId}` };
      if (pane.state !== 'exited' || ptys.has(pane.id)) {
        return { ok: false, exitCode: 1, paneId, refused: 'live', message: `els reap: pane ${paneId} is live — refusing to reap a live pane` };
      }
      const retentionMs = options?.retentionMs ?? deps.exitedRetentionMs ?? loadExitedPaneReapPolicy().retentionMs;
      if (pane.exitedAt === undefined || (!options?.ignoreRetention && now() - pane.exitedAt < retentionMs)) {
        return { ok: false, exitCode: 1, paneId, refused: 'retention', message: `els reap: pane ${paneId} is within retention window` };
      }
      // SERVE-RESTART-KEEPS-LIVE-HOLDERS (12-08 14:01): 30 min after a stalled boot recorded 12 live seat panes «connection
      // lost», the reaper dropped their rows and the close-sweep would have SIGTERMed every session. Such a row is kept
      // while its holder still runs — the next start re-adopts it.
      if (pane.exitReason === HOLDER_CONNECTION_LOST_REASON && deps.holderStillLive?.(pane.id) === true) {
        return { ok: false, exitCode: 1, paneId, refused: 'live', message: `els reap: pane ${paneId} lost its holder connection but the holder still runs — kept for re-adoption` };
      }
      if (!deps.archiveExited) {
        return { ok: false, exitCode: 1, paneId, refused: 'no-archive', message: `els reap: no archive handler configured for ${paneId}` };
      }
      try {
        const archived = deps.archiveExited(pane);
        const archivePath = typeof archived === 'string' ? archived : undefined;
        const panes = journal.panes.filter((row) => row.id !== pane.id);
        const tabs = panes.some((row) => row.tabId === pane.tabId)
          ? journal.tabs : journal.tabs.filter((row) => row.id !== pane.tabId);
        commit({ ...journal, panes, tabs });
        deps.onPaneClosed?.(pane.id);
        deps.onPaneRelease?.(pane.id);
        reportWorkerStateSafe(pane.id, null, 'done');
        deps.onPaneReaped?.(pane, archivePath);
        return {
          ok: true,
          exitCode: 0,
          paneId: pane.id,
          ...(archivePath ? { archivePath } : {}),
          message: `els reap: archived and removed exited pane ${pane.id}`,
        };
      } catch (error) {
        const errText = message(error);
        process.stderr.write(`els reap: ${pane.id} kept: ${errText}\n`);
        return { ok: false, exitCode: 1, paneId: pane.id, refused: 'archive-failed', message: `els reap: ${pane.id} kept: ${errText}` };
      }
    },

    /** Archive the original saved screen before removing aged exited panes. Live panes are never candidates. */
    reapExited(options?: { readonly retentionMs?: number }): number {
      if (!deps.archiveExited) return 0;
      const retentionMs = options?.retentionMs ?? deps.exitedRetentionMs ?? loadExitedPaneReapPolicy().retentionMs;
      let reaped = 0;
      for (const pane of [...journal.panes]) {
        if (pane.state !== 'exited' || pane.exitedAt === undefined || ptys.has(pane.id)
          || now() - pane.exitedAt < retentionMs) continue;
        // SERVE-RESTART-KEEPS-LIVE-HOLDERS: a «connection lost» row whose holder still runs is kept for re-adoption.
        if (pane.exitReason === HOLDER_CONNECTION_LOST_REASON && deps.holderStillLive?.(pane.id) === true) continue;
        try {
          const archived = deps.archiveExited(pane);
          const archivePath = typeof archived === 'string' ? archived : undefined;
          const panes = journal.panes.filter((row) => row.id !== pane.id);
          const tabs = panes.some((row) => row.tabId === pane.tabId)
            ? journal.tabs : journal.tabs.filter((row) => row.id !== pane.tabId);
          commit({ ...journal, panes, tabs });
          deps.onPaneClosed?.(pane.id);
          deps.onPaneRelease?.(pane.id);
          reportWorkerStateSafe(pane.id, null, 'done');
          deps.onPaneReaped?.(pane, archivePath);
          reaped += 1;
        } catch (error) {
          process.stderr.write(`els reap: ${pane.id} kept: ${message(error)}\n`);
        }
      }
      return reaped;
    },

    newPane(input: ElsNewInput): ElsResult {
      if (!input.ws.trim()) return { exitCode: 2, message: 'els new: --ws is required' };
      if (!input.cwd.trim()) return { exitCode: 2, message: 'els new: --cwd is required' };
      if (!input.command[0]) return { exitCode: 2, message: 'els new: command after -- is required' };
      // §6-4 SHELL-ISOLATION-TRIAGE: els shell tabs share the exact same isolation + env allowlist decider as RunShell.
      const triage = triageElsShellTab({
        command: input.command,
        mode: input.mode ?? 'bg',
        sandbox: input.sandbox,
        network: input.network,
        isolation: input.isolation,
        ...(input.env ? { env: input.env } : {}),
        ...(input.requiresSecret !== undefined ? { requiresSecret: input.requiresSecret } : {}),
      }, input.parentEnv ?? process.env);
      if (!triage.allowed) {
        return { exitCode: 2, message: `els new: rejected: ${triage.reason}` };
      }
      if (triage.slot !== 'pane') {
        return { exitCode: 2, message: `els new: rejected: ${triage.isolation} (slot=${triage.slot}) cannot run in a persistent pane` };
      }
      const label = input.title?.trim() || input.command[0];
      // Decide the workspace and ids first: the PTY's env names its workspace, and the PTY must exist before the journal changes.
      let ws: Workspace; let existing: Workspace | undefined; let tabId: string; let paneId: string;
      try {
        const taken = journalIds(journal);
        existing = findWorkspace(journal, input.ws);
        ws = existing ?? { id: freshId('w', taken), name: input.ws, rootCwd: input.cwd, purpose: '', host: 'local' };
        tabId = freshId('t', taken);
        paneId = freshId('p', taken);
      } catch (error) { return { exitCode: 1, message: `els new: ${message(error)}` }; }
      let pty: ElsPty;
      // ELS-NEW-SEAT-MAIL-ROUTE-FU: bind standalone agent panes opened in a seat cwd to that seat's identity at spawn time.
      const seatIdentity = inferredNewPaneSeat(input);
      // A worker child (parentPane) is not its owner's seat: it gets its parent's pane id, never the owner as ELANOUS_TRACK.
      const seatEnv = seatIdentity ?? (input.parentPane ? undefined : input.ownerSeat);
      // Its own mail identity (never its parent's): «<parent seat>-<pane id>», and the seat it reports to.
      const parentRow = input.parentPane ? journal.panes.find((pane) => pane.id === input.parentPane) : undefined;
      const parentSeat = parentRow ? parentRow.seatIdentity ?? parentRow.ownerSeat : undefined;
      // HAND-WORKSPACE: the resolver may move the PTY into the seat's hand folder — make it first (12-02 ENOENT), or say why not.
      let workRoots: ReturnType<typeof resolveHandWorkRoots>;
      try { workRoots = input.contractEnv ? null : resolveHandWorkRoots({ seat: seatEnv ?? parentSeat, cwd: input.cwd, ensureDirs: true, kind: 'tui' }); }
      catch (error) { return { exitCode: 1, message: `els new: ${message(error)}` }; }
      if (workRoots?.ensureError) process.stderr.write(`els new: hand folders not made (${workRoots.ensureError}) — pane keeps ${input.cwd}\n`);
      const spawnCwd = workRoots ? workRoots.effectiveCwd : input.cwd;
      const workerEnv = input.parentPane ? { ELANOUS_ELS_PARENT_PANE: input.parentPane, ELANOUS_ELS_WORKER_ID: `${parentSeat ?? 'WORKER'}-${paneId.toUpperCase()}`,
        ...(parentSeat ? { ELANOUS_ELS_PARENT_SEAT: parentSeat } : {}) } : {};
      const safeInputEnv: Record<string, string> = {};
      if (input.env) {
        for (const key of Object.keys(input.env)) {
          if (Object.hasOwn(triage.env, key)) safeInputEnv[key] = triage.env[key]!;
        }
      }
      try { pty = deps.spawn(input.command, spawnCwd, label, { ...safeInputEnv, ELANOUS_ELS_WS: ws.name, ELANOUS_ELS_PANE: paneId, ...(seatEnv ? { ELANOUS_TRACK: seatEnv } : {}), ...(workRoots ? workRoots.env : {}), ...workerEnv }, input.parent, input.contractEnv); }
      catch (error) { return { exitCode: 1, message: `els new: failed to spawn: ${message(error)}` }; }
      let address = '';
      try {
        const tab: Tab = { id: tabId, workspaceId: ws.id, label, focusPaneId: paneId };
        const pane: Pane = { id: paneId, tabId, kind: 'pty', title: label, cwd: spawnCwd, command: input.command,
          state: 'working', restore: 'cwd', ptyId: pty.id, scrollback: '', ...(input.ownerSeat ? { ownerSeat: input.ownerSeat } : {}),
          ...(seatIdentity ? { seatIdentity } : {}),
          ...(input.parentPane ? { parentPane: input.parentPane } : {}),
          ...(podRuntime(input.command) ? { place: { host: ws.host, runtime: 'pod' as const } } : {}) };
        address = paneAddress(ws, tab, pane);
        firstSeen.set(pane.id, now());
        commit(addPane(addTab(existing ? journal : upsertWorkspace(journal, ws), tab), pane));
        reportWorkerSpawnSafe(pane, ws);
        if (workRoots && !workRoots.ensureError) {
          try {
            const { registerHostWorkspace } = require('../cli/host-cli.js') as typeof import('../cli/host-cli.js');
            registerHostWorkspace({ path: workRoots.workRoot, owner: workRoots.seat, purpose: label, ttl: null });
          } catch (error) { process.stderr.write(`els new: workspace registration failed: ${message(error)}\n`); }
        }
      } catch (error) {
        // Nothing records this PTY: stop it rather than leave an unlisted process.
        try { pty.kill(); } catch { /* already gone */ }
        return { exitCode: 1, message: `els new: ${message(error)}` };
      }
      ptys.set(paneId, pty); openedAt.set(paneId, now());
      watchCwd(paneId, pty);
      const createdPane = journal.panes.find((row) => row.id === paneId);
      if (createdPane?.place?.runtime === 'pod') {
        const podPlace = { host: createdPane.place.host, runtime: 'pod' as const };
        const podHandle = createPodTabUnifiedWorker({
          paneId,
          title: label,
          place: podPlace,
          command: input.command,
          stopPane: (reason) => { closePaneRef?.(paneId, reason); },
          ...(deps.workerRegistryMirror ? { registryMirror: deps.workerRegistryMirror } : {}),
        });
        podWorkers.set(paneId, podHandle);
        if (deps.workerRegistry) {
          try { deps.workerRegistry.register(podHandle.worker); }
          catch { /* registry collision must not drop an already-saved pane */ }
        }
      }
      const ptyId = pty.id;
      pty.onExit(() => {
        if (!recordExit(paneId, ptyId, pty)) return;
        const podHandle = podWorkers.get(paneId);
        if (podHandle) {
          podWorkers.delete(paneId);
          const info = pty.exitInfo?.();
          podHandle.notifyExit(info?.code === 0 ? 'done' : 'failed', info?.reason ?? null);
        }
        try { deps.onPaneRelease?.(paneId); } catch { /* release hook must not break exit recording */ }
        captureFinalScreen(paneId, pty);
      });
      return { exitCode: 0, message: JSON.stringify({ address, pane: paneId, ptyId, cwd: spawnCwd, ...(seatIdentity ? { seat: seatIdentity } : {}) }) };
    },

    reportBuild(paneId: string, sha: string, version?: string, stamp?: string): ElsResult {
      const pane = journal.panes.find((row) => row.id === paneId);
      if (!pane || !livePty(pane) || !/^[a-f0-9]{40}$/i.test(sha)) return { exitCode: 1, message: 'els build: invalid pane or sha' };
      const label = typeof version === 'string' && version.length <= 64 && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) ? version : undefined;
      const timestamp = typeof stamp === 'string' && /^\d{6}_\d{4}$/.test(stamp) ? stamp : undefined;
      builds.set(paneId, { sha: sha.toLowerCase(), seen: now(), version: label, stamp: timestamp });
      return { exitCode: 0, message: 'els build: recorded' };
    },

    /** The list may have changed (any journal change or a pane's foreground kind). The callback must be cheap. */
    onChange(listener: () => void): { dispose(): void } {
      changeListeners.add(listener);
      return { dispose: () => { changeListeners.delete(listener); } };
    },

    /** Atomically assign one coordinator; a failed journal write leaves the previous assignment intact. */
    setCoordinator(ref: string, peerPid?: number): ElsResult {
      if (typeof ref !== 'string' || !ref.trim()) return { exitCode: 2, message: 'els ws coordinator: workspace required' };
      const target = findWorkspace(journal, ref);
      if (!target) return { exitCode: 1, message: `els ws coordinator: unknown workspace ${ref}` };
      const previous = coordinatorOf();
      const workspaces = journal.workspaces.map(ws => {
        const { role: _role, ...rest } = ws;
        return ws.id === target.id ? { ...rest, role: 'coordinator' as const } : rest;
      });
      const result = `els ws coordinator: ${previous?.id ?? 'none'} -> ${target.id}`;
      const audit = { at: new Date(now()).toISOString(), op: 'coordinator' as const, result, ...(peerPid !== undefined ? { peerPid } : {}) };
      try { commit({ ...journal, workspaces, coordinatorAudit: [...(journal.coordinatorAudit ?? []), audit] }); }
      catch (error) { return { exitCode: 1, message: `els ws coordinator: not saved: ${message(error)}` }; }
      return { exitCode: 0, message: result };
    },

    /** Server-local HQ designation, distinct from workspace coordinator roles. */
    setHqCoordinator(seat: string): ElsResult {
      if (typeof seat !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(seat))
        return { exitCode: 2, message: 'els hq coordinator: valid seat required' };
      if (journal.hqCoordinatorSeat === seat) return { exitCode: 0, message: `els hq coordinator: ${seat} (unchanged)` };
      if (journal.hqCoordinatorSeat) return { exitCode: 1, message: `els hq coordinator: already assigned to ${journal.hqCoordinatorSeat}; cannot assign ${seat}` };
      const matches = journal.panes.filter(p => paneSeat(p) === seat);
      if (matches.length !== 1) return { exitCode: 1, message: `els hq coordinator: seat ${seat} ${matches.length ? 'is duplicated' : 'not found'}` };
      try { commit({ ...journal, hqCoordinatorSeat: seat }); }
      catch (error) { return { exitCode: 1, message: `els hq coordinator: not saved: ${message(error)}` }; }
      return { exitCode: 0, message: `els hq coordinator: ${seat}` };
    },

    /** Designate a seat already present exactly once in this space; preserve the global coordinator role. */
    setSpaceCoordinator(ref: string, seat: string): ElsResult {
      if (typeof ref !== 'string' || !ref.trim() || typeof seat !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(seat))
        return { exitCode: 2, message: 'els ws coordinator: workspace and valid seat required' };
      const ws = findWorkspace(journal, ref);
      if (!ws) return { exitCode: 1, message: `els ws coordinator: unknown workspace ${ref}` };
      const matches = journal.panes.filter(pane => pane.kind === 'pty' && paneSeat(pane) === seat);
      if (matches.length !== 1) return { exitCode: 1, message: `els ws coordinator: seat ${seat} ${matches.length ? 'is duplicated' : 'not found'}` };
      const tab = journal.tabs.find(row => row.id === matches[0]!.tabId);
      if (tab?.workspaceId !== ws.id) return { exitCode: 1, message: `els ws coordinator: seat ${seat} is not in ${ws.name}` };
      if (journal.workspaces.some(row => row.id !== ws.id && row.coordinatorSeat === seat))
        return { exitCode: 1, message: `els ws coordinator: seat ${seat} already coordinates another workspace` };
      if (ws.coordinatorSeat === seat) return { exitCode: 0, message: `els ws coordinator: ${ws.name} = ${seat} (unchanged)` };
      const workspaces = journal.workspaces.map(row => row.id === ws.id ? { ...row, coordinatorSeat: seat } : row);
      try { commit({ ...journal, workspaces }); }
      catch (error) { return { exitCode: 1, message: `els ws coordinator: not saved: ${message(error)}` }; }
      return { exitCode: 0, message: `els ws coordinator: ${ws.name} = ${seat}` };
    },

    /** Only an authenticated owner view calls this after selecting a local pane. */
    rememberFocus(ref: string): void {
      const hit = resolve(ref);
      if (!hit) return;
      const lastFocus = { workspaceId: hit.ws.id, tabId: hit.tab.id, paneId: hit.pane.id };
      const old = journal.lastFocus;
      if (old?.workspaceId === lastFocus.workspaceId && old.tabId === lastFocus.tabId && old.paneId === lastFocus.paneId) return;
      const error = persist({ ...journal, lastFocus });
      if (error) process.stderr.write(`els: focus not saved yet: ${error}\n`);
    },

    /** Record an empty local workspace only; stale IDs and populated spaces are refused. */
    rememberEmptyWorkspace(ref: string): void {
      const ws = journal.workspaces.find(row => row.id === ref);
      if (!ws || journal.tabs.some(tab => tab.workspaceId === ws.id && journal.panes.some(pane => pane.tabId === tab.id))) return;
      if (journal.lastFocus?.workspaceId === ws.id && journal.lastFocus.tabId === undefined) return;
      const error = persist({ ...journal, lastFocus: { workspaceId: ws.id } });
      if (error) process.stderr.write(`els: focus not saved yet: ${error}\n`);
    },

    list(): ElsResult {
      // An explicit role wins; otherwise select the first OP workspace, without writing on the listing path.
      const coordinator = coordinatorOf();
      const workspaces = journal.workspaces.map(ws => ws.id === coordinator?.id ? { ...ws, role: 'coordinator' as const } : ws)
        .sort((a, b) => Number(b.id === coordinator?.id) - Number(a.id === coordinator?.id));
      // Panes come out in the order a person set: workspaces in journal order, tabs in journal order inside each, panes by
      // journal order inside a tab — so every client (els, the eln side tab) draws the same list from the same answer.
      const wsAt = (id: string): number => workspaces.findIndex((row) => row.id === id);
      const tabAt = (id: string): number => journal.tabs.findIndex((row) => row.id === id);
      const isSpaceCoordinatorTab = (tab: Tab): boolean => {
        const seat = journal.workspaces.find(ws => ws.id === tab.workspaceId)?.coordinatorSeat;
        if (!seat) return false;
        const matches = journal.panes.filter(pane => pane.kind === 'pty' && paneSeat(pane) === seat);
        return matches.length === 1 && matches[0]!.tabId === tab.id;
      };
      const masterPolicy = readMasterTabsPolicy();
      const masterOf = (tab: Tab, pane: Pane): number | undefined => masterRank({ label: tab.label, seat: paneSeat(pane), parentPane: pane.parentPane ?? null }, masterPolicy);
      const ordered = journal.panes.map((pane, index) => ({ pane, index, tab: journal.tabs.find((row) => row.id === pane.tabId) }))
        .filter((row): row is { pane: Pane; index: number; tab: Tab } => row.tab !== undefined)
        // ELS-MASTER-TABS (CEO 12-01 13:0x): the master tabs (OP · CLAUDE-OP) lead their space in policy order, before the
        // space coordinator — derived on every listing, so a restart or a new tab never pushes them back.
        .sort((a, b) => wsAt(a.tab.workspaceId) - wsAt(b.tab.workspaceId) || masterSortKey(masterOf(a.tab, a.pane)) - masterSortKey(masterOf(b.tab, b.pane)) || Number(isSpaceCoordinatorTab(b.tab)) - Number(isSpaceCoordinatorTab(a.tab)) || tabAt(a.tab.id) - tabAt(b.tab.id) || a.index - b.index);
      const desired = desiredSha();
      // JUD #39000 FU: the mail ledger is read once per listing for all seats (not once per pane), with a short wait.
      // ELS-SERVER-MAINLOOP-STARVATION: in the server this is the cached answer of the badge worker (no ledger read here).
      const displayCwd = (pane: Pane) => livePty(pane) ? foregroundCwds.get(pane.id) ?? pane.cwd : pane.cwd;
      const badges = (deps.mailBadges ?? mailBadgesOf)(ordered.map(({ pane }) => paneSeat(pane)).filter((seat): seat is string => seat !== null));
      // ELS-GIT-AWARENESS-HERDR (OP #139752): refresh is a debounced, fire-and-forget macrotask — the rows below read
      // the cache only, so a listing never queues behind git (#39546: typing latency stays zero).
      gitLabels.refresh([...new Set(ordered.map(({ pane }) => displayCwd(pane)))]);
      const panes = ordered.flatMap(({ pane, tab }) => {
        const ws = journal.workspaces.find((row) => row.id === tab.workspaceId);
        if (!ws) return [];
        const live = livePty(pane);
        const report = builds.get(pane.id);
        const sha = live && report && now() - report.seen < 90_000 ? report.sha : undefined;
        const build = { sha: sha ?? null, source: sha ? 'self-reported' : 'unknown', trusted: false, desired: desired ?? null,
          age: buildAge(sha, desired, gitAncestor),
          ...(sha && report?.version ? { version: report.version } : {}),
          ...(sha && report?.stamp ? { stamp: report.stamp } : {}) };
        const cwd = displayCwd(pane);
        const git = gitLabels.labelFor(cwd);   // ELS-GIT-AWARENESS-HERDR: cache read only — no git on the request path
        // A worker child sits in its parent's folder but is not that seat (DEMO-FANOUT-LIVE-OP-SEAT).
        const seat = paneSeat(pane);
        const unreadMail = seat !== null ? badges.get(seat) ?? null : null;
        // ELS-TAB-STATE-BADGE: the badge is the contract state; a working pane with no output, `do` or first sight for the
        // stall window reads `stalled`. The server computes it (one clock), so every client — `els ls`, sidetab — shows the same.
        const unavailableReason = unavailableCwds.get(pane.id);
        const fg = foregrounds.get(pane.id);
        const reported = agentTurns.get(pane.id);
        const lastOutput = live?.lastOutputAt?.();
        const listedState = pane.state === 'exited' ? 'exited' : live ? pane.state : unavailableReason ? 'blocked' : 'idle';
        // ELS-AGENT-STATUS-UNKNOWN: a live pane always gets a status. Self-report (an eln turn event) wins; without one
        // (an eln started before #39760, an agent, a pane whose foreground probe missed) the PTY's own output time decides:
        // output within the window = working, otherwise idle. Only a row the server has no pane data for shows unknown.
        const byOutput: PaneState = lastOutput !== undefined && now() - lastOutput <= AGENT_OUTPUT_ACTIVE_MS ? 'working' : 'idle';
        const activityState: PaneState | 'unknown' = pane.state === 'exited' ? 'exited' : !live ? unavailableReason ? 'blocked' : 'idle'
          : !fg ? byOutput : fg.kind === 'eln' ? reported?.state ?? byOutput
          : fg.kind === 'codex' || fg.kind === 'claude' || fg.kind === 'grok' ? byOutput
          : fg.kind === 'shell' ? 'idle' : 'working';
        if (!firstSeen.has(pane.id)) firstSeen.set(pane.id, now());
        // Last-event policy: the REAL last event wins — the PTY's own lastOutputAt (a reattached holder pane keeps the output
        // time it really had before this server restarted) or the last `do` delivered, whichever is later. firstSeen
        // (the first time THIS server run saw the pane) is only the floor for a pane with no real event at all (never
        // printed, no `do`, no timestamp from its PTY); it never overrides an older real output. Memory only, nothing persisted.
        const realEventAtMs = Math.max(live?.lastOutputAt?.() ?? 0, lastDelivery.get(pane.id) ?? 0);
        const lastEventAtMs = realEventAtMs > 0 ? realEventAtMs : firstSeen.get(pane.id)!;
        const badge = tabBadge({ state: listedState, lastEventAtMs }, now());
        // SEAT-STATE-ENUM: the pane status as codes — the eln's own report when it is the foreground, else the server's facts.
        const elnReport = live && fg?.kind === 'eln' ? reported : undefined;
        // WORKER-UNIFY-V2 profile (§19): the OBSERVED model — the eln's own meta report, else the --model of the live
        // foreground command line (an ACP-brained eln `--model claude:…` that has not reported yet). Decided here, at the origin,
        // so a federated reader (the hand pool · DSP · the guardian) reads the same brain for a remote hand as for a local one.
        const observedModel = elnReport?.model ?? (live && fg ? commandModel(fg.command) : undefined);
        const status = seatClock.stamp(pane.id, seatStatusOf({ exited: pane.state === 'exited', activityState, stalled: badge.stalled,
          ...(elnReport?.seat ? { reported: elnReport.seat } : {}), ...(elnReport?.waitingInput ? { legacyWaitingInput: true } : {}),
          ...(unavailableReason ? { unavailable: true } : {}) }));
        return [{ build, lastEventAtMs, badge: badge.state, badgeLabel: badge.label, stalled: badge.stalled, status, ...(observedModel ? { model: observedModel } : {}), address: paneAddress(ws, tab, pane), workspace: ws.name, tab: tab.id, pane: pane.id, title: pane.title, kind: pane.kind,
          ...(ws.name === POPUP_WS ? { inputHolder: popupControllers.get(pane.id)?.split(':', 1)[0] ?? null } : {}),
          cwd, ...(git ? { git } : {}), command: pane.command, state: listedState, activityState, ...(unavailableReason ? { unavailableReason } : {}),
          size: sizes.get(pane.id) ?? { cols: DEFAULT_PANE_COLS, rows: DEFAULT_PANE_ROWS },
          ptyId: live ? pane.ptyId : '', ...(live?.pid ? { pid: live.pid } : {}), restore: pane.restore, seat, unreadMail,
          ...(ws.coordinatorSeat && paneSeat(pane) === ws.coordinatorSeat && isSpaceCoordinatorTab(tab) ? { spaceCoordinator: true } : {}),
          ...(masterOf(tab, pane) !== undefined ? { master: true } : {}),
          ...(live && foregrounds.has(pane.id) ? { kind: foregrounds.get(pane.id)!.kind, fgCommand: foregrounds.get(pane.id)!.command } : {}),
          ...(pane.place ? { place: pane.place } : {}),
          ...(pane.state === 'exited' && pane.exitReason !== undefined ? { exit: { code: pane.exitCode ?? null, reason: pane.exitReason, tail: pane.exitTail ?? [] } } : {}),
          ...(pane.parentPane ? { parentPane: pane.parentPane, turnsDone: reported?.turnsDone ?? 0 } : {}),
          ...(pane.capsuleWorkerId ? { capsuleWorkerId: pane.capsuleWorkerId } : {}),
          ...(pane.inbox?.length ? { inbox: pane.inbox } : {}) }];
      });
      // ELS-MASTER-TABS: the tab array follows the same order (a client drawing from `tabs` sees the masters first too).
      // Each workspace's tabs are re-ordered inside the slots that workspace already holds — other rows keep their places.
      const tabRank = (tab: Tab): number => Math.min(Number.MAX_SAFE_INTEGER, ...journal.panes.filter((pane) => pane.tabId === tab.id).map((pane) => masterSortKey(masterOf(tab, pane))));
      const tabs: Array<Tab & { master?: true }> = [...journal.tabs];
      for (const wsId of new Set(journal.tabs.map((tab) => tab.workspaceId))) {
        const slots = journal.tabs.flatMap((tab, index) => tab.workspaceId === wsId ? [index] : []);
        const sorted = slots.map((index) => journal.tabs[index]!).map((tab, at) => ({ tab, at, rank: tabRank(tab) }))
          .sort((a, b) => a.rank - b.rank || a.at - b.at);
        slots.forEach((slot, i) => { const { tab, rank } = sorted[i]!; tabs[slot] = rank < Number.MAX_SAFE_INTEGER ? { ...tab, master: true } : tab; });
      }
      return { exitCode: 0, message: JSON.stringify({ workspaces, tabs, panes, ...(journal.lastFocus ? { lastFocus: journal.lastFocus } : {}), ...(journal.hqCoordinatorSeat ? { hqCoordinatorSeat: journal.hqCoordinatorSeat } : {}), ...(journal.hqAuthorityLocation ? { hqAuthorityLocation: journal.hqAuthorityLocation } : {}) }, null, 2) };
    },

    /**
     * Move a workspace (before another workspace, or to the end) or a tab (before another tab of the SAME workspace, or to
     * the end of its workspace). The order is the journal's own array order, saved with the journal: it survives a restart
     * and every client reads the same one. A failed save leaves the order as it was.
     */
    reorder(input: { kind: string; id: string; before?: string }): ElsResult {
      if (input.kind !== 'workspace' && input.kind !== 'tab') return { exitCode: 2, message: 'els reorder: kind must be workspace or tab' };
      if (typeof input.id !== 'string' || (input.before !== undefined && typeof input.before !== 'string')) return { exitCode: 2, message: 'els reorder: id and before must be strings' };
      // The end is spelled three ways — omitted, "" or "end" — and means the same (a caller with an empty --before must not
      // be refused or, worse, move something else). Any other text must name an existing workspace/tab.
      const before = input.before === undefined || input.before === '' || input.before === 'end' ? undefined : input.before;
      if (input.kind === 'workspace') {
        const moving = findWorkspace(journal, input.id);
        if (!moving) return { exitCode: 1, message: `els reorder: unknown workspace ${input.id}` };
        const target = before === undefined ? undefined : findWorkspace(journal, before);
        if (before !== undefined && !target) return { exitCode: 1, message: `els reorder: unknown workspace ${before}` };
        if (target?.id === moving.id) return { exitCode: 0, message: `els reorder: ${moving.id} stays` };
        const rest = journal.workspaces.filter((row) => row.id !== moving.id);
        const at = target ? rest.findIndex((row) => row.id === target.id) : rest.length;
        const workspaces = [...rest.slice(0, at), moving, ...rest.slice(at)];
        try { commit({ ...journal, workspaces }); } catch (error) { return { exitCode: 1, message: `els reorder: not saved: ${message(error)}` }; }
        return { exitCode: 0, message: `els reorder: workspace ${moving.id} moved` };
      }
      const moving = journal.tabs.find((row) => row.id === input.id);
      if (!moving) return { exitCode: 1, message: `els reorder: unknown tab ${input.id}` };
      const target = before === undefined ? undefined : journal.tabs.find((row) => row.id === before);
      if (before !== undefined && !target) return { exitCode: 1, message: `els reorder: unknown tab ${before}` };
      if (target && target.workspaceId !== moving.workspaceId) return { exitCode: 2, message: 'els reorder: a tab moves inside its own workspace' };
      if (target?.id === moving.id) return { exitCode: 0, message: `els reorder: ${moving.id} stays` };
      const rest = journal.tabs.filter((row) => row.id !== moving.id);
      const at = target
        ? rest.findIndex((row) => row.id === target.id)
        : rest.reduce((last, row, index) => row.workspaceId === moving.workspaceId ? index + 1 : last, rest.length);
      const tabs = [...rest.slice(0, at), moving, ...rest.slice(at)];
      try { commit({ ...journal, tabs }); } catch (error) { return { exitCode: 1, message: `els reorder: not saved: ${message(error)}` }; }
      return { exitCode: 0, message: `els reorder: tab ${moving.id} moved` };
    },

    /** Move the existing tab without touching any pane, PTY, cwd, or credential. */
    moveTab(tabId: string, workspace: string): ElsResult {
      if (typeof tabId !== 'string' || !tabId || typeof workspace !== 'string' || !workspace)
        return { exitCode: 2, message: 'els tab move: tab and workspace required' };
      const tab = journal.tabs.find(row => row.id === tabId);
      const dest = findWorkspace(journal, workspace);
      if (!tab || !dest) return { exitCode: 1, message: 'els tab move: unknown tab or workspace' };
      if (tab.workspaceId === dest.id) return { exitCode: 0, message: `els tab move: ${tab.id} stays` };
      const tabs = journal.tabs.map(row => row.id === tab.id ? { ...row, workspaceId: dest.id } : row);
      try { commit({ ...journal, tabs }); }
      catch (error) { return { exitCode: 1, message: `els tab move: not saved: ${message(error)}` }; }
      deps.onTabMoved?.(journal.panes.filter(row => row.tabId === tab.id).map(row => row.id), dest.name);
      return { exitCode: 0, message: `els tab move: ${tab.id} -> ${dest.id}` };
    },

    /**
     * ELS-DOOR-STRUCT-OPS: rename a workspace or a tab. The name is a person-facing label only — permissions key on
     * stable ids, never names (control.ts pins names to ids on load), so a rename moves no permission.
     */
    rename(input: { kind: string; id: string; name: string }): ElsResult {
      if (input.kind !== 'workspace' && input.kind !== 'tab') return { exitCode: 2, message: 'els rename: kind must be workspace or tab' };
      if (typeof input.id !== 'string' || typeof input.name !== 'string' || !input.name.trim()) return { exitCode: 2, message: 'els rename: id and a non-empty name are required' };
      if (input.kind === 'workspace') {
        if (findWorkspace(journal, input.id)?.name === POPUP_WS || input.name.trim() === POPUP_WS)
          return { exitCode: 1, message: 'The popup terminal workspace is reserved.' };
        // Server authorization pins an exact id; never let another workspace's name shadow it.
        const ws = journal.workspaces.find(row => row.id === input.id) ?? findWorkspace(journal, input.id);
        if (!ws) return { exitCode: 1, message: `els rename: unknown workspace ${input.id}` };
        const workspaces = journal.workspaces.map((row) => row.id === ws.id ? { ...row, name: input.name } : row);
        try { commit({ ...journal, workspaces }); } catch (error) { return { exitCode: 1, message: `els rename: not saved: ${message(error)}` }; }
        return { exitCode: 0, message: `els rename: workspace ${ws.id} renamed to ${input.name}` };
      }
      const tab = journal.tabs.find((row) => row.id === input.id);
      if (!tab) return { exitCode: 1, message: `els rename: unknown tab ${input.id}` };
      const name = clean(input.name);
      if (!name) return { exitCode: 2, message: 'els rename: a non-empty name is required' };
      const tabs = journal.tabs.map((row) => row.id === tab.id ? { ...row, label: name } : row);
      // LEAD-DISPLAY-NAME (대표 12-21 09:2x «탭 label · 패널 title 이 갈라졌다»): a one-pane tab's pane title follows its label · in a split
      // tab only the panes that carried the old label follow (a pane named on its own keeps its name).
      const own = journal.panes.filter((row) => row.tabId === tab.id);
      const panes = journal.panes.map((row) => row.tabId === tab.id && (own.length === 1 || row.title === tab.label) ? { ...row, title: name } : row);
      try { commit({ ...journal, tabs, panes }); } catch (error) { return { exitCode: 1, message: `els rename: not saved: ${message(error)}` }; }
      return { exitCode: 0, message: `els rename: tab ${tab.id} renamed to ${name}` };
    },

    /** ELS-DOOR-STRUCT-OPS: close every pane of a tab, then the tab itself. Same shape as `close` for a pane. */
    closeTab(ref: string): ElsResult {
      if (typeof ref !== 'string' || !ref) return { exitCode: 2, message: 'els tab close: tab id required' };
      const tab = journal.tabs.find((row) => row.id === ref);
      if (!tab) return { exitCode: 1, message: `els close: unknown tab ${ref}` };
      const panes = journal.panes.filter((row) => row.tabId === tab.id);
      for (const pane of panes) {
        const pty = ptys.get(pane.id);
        unwatchCwd(pane.id);
        unavailableCwds.delete(pane.id);
        ptys.delete(pane.id);
        queues.delete(pane.id);
        popupControllers.delete(pane.id);
        if (pty) { try { pty.kill(); } catch { /* already gone */ } }
        deps.onPaneClosed?.(pane.id); // OP #128343: 발급 토큰 회수
        if (pane.kind === 'harness-child') {
          virtualOutputListeners.delete(pane.id);
          deps.onVirtualClosed?.(pane.id);
        } else {
          reportWorkerClose(pane);
        }
      }
      const saveError = persist({ ...journal, tabs: journal.tabs.filter((row) => row.id !== tab.id),
        panes: journal.panes.filter((row) => row.tabId !== tab.id) });
      return { exitCode: 0, message: `els close: tab ${tab.id} (${panes.length} panes)${saveError ? ` (not saved yet: ${saveError})` : ''}` };
    },

    /** A person typing in an attached view: raw bytes to the pane's PTY, no queue and no «⇢» line. The settle clock starts,
     *  so a queued `do` waits for the person to stop typing instead of landing in the middle of a word. */
    input(ref: string, bytes: string, person = false): ElsResult {
      if (typeof bytes !== 'string') return { exitCode: 2, message: 'els input: bytes must be a string' };
      if (Buffer.byteLength(bytes, 'utf8') > MAX_INPUT_BYTES) return { exitCode: 2, message: `els input: more than ${MAX_INPUT_BYTES} bytes at once` };
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els input: unknown pane ${ref}` };
      if (!person && hit.ws.name === POPUP_WS) return popupInputRefused;
      const pty = livePty(hit.pane);
      if (!pty) return { exitCode: 1, message: `els input: ${hit.pane.id} is not running` };
      try { pty.write(bytes); } catch (error) { return { exitCode: 1, message: `els input: ${message(error)}` }; }
      rawInputVersion.set(hit.pane.id, (rawInputVersion.get(hit.pane.id) ?? 0) + 1);
      lastDelivery.set(hit.pane.id, now());
      markMachine(hit.pane.id);
      return { exitCode: 0, message: '' };
    },

    /** LOOP-TAB-TALK: the owner's attach stream (the person at the keyboard · server.ts serveAttach with the owner credential) —
     *  the same write as `input`, but the pane's newest bytes are then the person's (`status` personKeyAt). Only the server's
     *  owner-attach branch calls this; every other caller of `input` is a machine lane. */
    personInput(ref: string, bytes: string): ElsResult {
      const done = this.input(ref, bytes, true);
      const paneId = done.exitCode === 0 ? resolve(ref)?.pane.id : undefined;
      if (paneId) { personKeyAt.set(paneId, now()); machineInputAt.delete(paneId); }
      return done;
    },

    takePopupInput(pane: string, controller: string): ElsResult {
      if (resolve(pane)?.ws.name !== POPUP_WS || !this.paneIsLive(pane))
        return { exitCode: 1, message: 'Popup terminal is closed.' };
      if (popupControllers.get(pane) !== controller) {
        popupControllers.set(pane, controller);
        rawInputVersion.set(pane, (rawInputVersion.get(pane) ?? 0) + 1);
        notifyChange();
      }
      return { exitCode: 0, message: '' };
    },

    releasePopupInput(pane: string, controller: string): void {
      if (popupControllers.get(pane) === controller) {
        popupControllers.delete(pane);
        notifyChange();
      }
    },

    typePopupInput(pane: string, controller: string, text?: string, enter?: boolean): ElsResult {
      if (resolve(pane)?.ws.name !== POPUP_WS || popupControllers.get(pane) !== controller)
        return { exitCode: 1, message: 'Take control of the popup terminal before typing.' };
      if (typeof text !== 'string' || SEND_TEXT_CONTROL.test(text) || typeof enter !== 'boolean')
        return { exitCode: 2, message: 'Type a single line of text.' };
      return this.personInput(pane, text + (enter ? '\r' : ''));
    },

    popupInputVersion(pane: string): number { return rawInputVersion.get(pane) ?? 0; },

    async popupKeys(pane: string, bytes: string, grant: () => boolean): Promise<ElsResult> {
      return serialized(pane, async () => {
        const hit = resolve(pane);
        const pty = hit && livePty(hit.pane);
        if (!hit || hit.ws.name !== POPUP_WS || !pty) return { exitCode: 1, message: 'Popup terminal is closed.' };
        if (Buffer.byteLength(bytes) > MAX_INPUT_BYTES) return { exitCode: 2, message: 'Terminal input is too long.' };
        if (await machineInputRefusal(hit.pane, pty) || !grant() || livePty(hit.pane) !== pty)
          return { exitCode: 1, message: 'These keys are not permitted for this popup terminal.' };
        try { pty.write(bytes); }
        catch { return { exitCode: 1, message: 'Could not send terminal keys.' }; }
        rawInputVersion.set(pane, (rawInputVersion.get(pane) ?? 0) + 1);
        markMachine(pane);
        return { exitCode: 0, message: '' };
      });
    },

    async readPopup(pane: string, lines?: number): Promise<ElsResult> {
      const hit = resolve(pane);
      if (hit?.ws.name !== POPUP_WS) return { exitCode: 1, message: 'Popup terminal not found.' };
      const pty = livePty(hit.pane);
      try {
        const screen = pty ? await pty.renderScreen() : unavailableScreen(hit.pane);
        if (lines === undefined) return { exitCode: 0, message: screen };
        const content = screen.replace(/^\[screen [^\]]*\]\n/, '').trimEnd();
        return { exitCode: 0, message: content.split('\n').slice(-lines).join('\n') };
      } catch (error) {
        return { exitCode: 1, message: `Could not read popup terminal: ${message(error)}` };
      }
    },

    /** The attached client's terminal size → the pane's PTY (the last client to ask wins; stage 2 has one view). */
    resize(ref: string, cols: number, rows: number): ElsResult {
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < MIN_COLS || cols > MAX_COLS || rows < MIN_ROWS || rows > MAX_ROWS) {
        return { exitCode: 2, message: `els resize: cols ${MIN_COLS}-${MAX_COLS} and rows ${MIN_ROWS}-${MAX_ROWS} (got ${String(cols)}x${String(rows)})` };
      }
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els resize: unknown pane ${ref}` };
      const pty = livePty(hit.pane);
      if (pty?.resize) {
        try { pty.resize(cols, rows); } catch (error) { return { exitCode: 1, message: `els resize: ${message(error)}` }; }
      }
      sizes.set(hit.pane.id, { cols, rows });
      return { exitCode: 0, message: `${cols}x${rows}` };
    },

    /** The pane's screen for an attached view: ANSI-coloured while the PTY runs, the saved text otherwise. Unlike `read` it
     *  never writes the journal — an attach asks ten times a second. */
    async frame(ref: string, scrollBack = 0, anchor?: number, view?: string): Promise<ElsResult> {
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els attach: unknown pane ${ref}` };
      const pty = livePty(hit.pane);
      // ELS-SCROLLBACK-REFLOW: a saved screen holds logical lines (holder snapshot) — shown wrapped at the pane's width now, not clipped.
      if (!pty) {
        const { cols, rows } = this.paneSize(hit.pane.id);
        const screen = wrapText(unavailableScreen(hit.pane), cols);
        if (hit.pane.kind !== 'harness-child') return { exitCode: 0, message: screen };
        const lines = screen.split('\n');
        if (lines.length <= rows) return { exitCode: 0, message: screen };
        // The attach paints only one page. Follow the tail by default and report the clamped offset
        // in the same header the attach already uses to accumulate scroll requests.
        const back = Math.min(Math.max(0, scrollBack), lines.length - rows);
        const end = lines.length - back;
        return { exitCode: 0, message: `[screen ${cols}x${rows} scrolled-back=${back}]\n${lines.slice(end - rows, end).join('\n')}` };
      }
      try { return { exitCode: 0, message: await pty.renderScreen({ ansi: true, ...(scrollBack > 0 ? { scrollBack } : {}), ...(anchor !== undefined ? { anchor } : {}), ...(view !== undefined ? { view } : {}) }) }; }
      catch (error) { return { exitCode: 1, message: `els attach: cannot render ${hit.pane.id}: ${message(error)}` }; }
    },

    /** ELS-TILE-FPS-SOAK: coalesced, bounded tile-grid frame read — deduplicates concurrent callers, skips re-renders
     *  when output has not advanced or within the short burst TTL, and bounds cached screen size for flat RSS. */
    async tileFrame(ref: string): Promise<ElsResult> {
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els tile: unknown pane ${ref}` };
      const paneId = hit.pane.id;
      const pty = livePty(hit.pane);
      if (!pty) {
        dropTileCache(paneId);
        return { exitCode: 0, message: boundTileScreen(unavailableScreen(hit.pane), tileFpsPolicy.maxScreenBytes, tileFpsPolicy.maxScreenLines) };
      }
      const at = now();
      const outputAt = (() => { try { return pty.lastOutputAt?.(); } catch { return undefined; } })();
      const cached = tileFrameCache.get(paneId);
      if (cached) {
        const unchanged = outputAt !== undefined && cached.outputAt !== undefined && outputAt === cached.outputAt;
        const freshBurst = at - cached.renderedAt < tileFpsPolicy.serverFrameTtlMs;
        if (unchanged || freshBurst) return { exitCode: 0, message: cached.screen };
      }
      const existing = tileFrameInFlight.get(paneId);
      if (existing) return existing;
      const task = (async (): Promise<ElsResult> => {
        try {
          const raw = await pty.renderScreen({ ansi: true });
          const screen = boundTileScreen(raw, tileFpsPolicy.maxScreenBytes, tileFpsPolicy.maxScreenLines);
          const renderedOutputAt = (() => { try { return pty.lastOutputAt?.(); } catch { return outputAt; } })();
          if (ptys.get(paneId) === pty) {
            tileFrameCache.set(paneId, { screen, renderedAt: now(), outputAt: renderedOutputAt });
          }
          return { exitCode: 0, message: screen };
        } catch (error) {
          return { exitCode: 1, message: `els tile: cannot render ${paneId}: ${message(error)}` };
        } finally {
          tileFrameInFlight.delete(paneId);
        }
      })();
      tileFrameInFlight.set(paneId, task);
      return task;
    },

    /** ELS-TYPING-LATENCY: true while the pane's program has bracketed paste on (DECSET 2004) — the attach keeps a
     *  pasted ESC[200~ … ESC[201~ only for such a pane. */
    bracketedPaste(ref: string): boolean {
      const hit = resolve(ref);
      const pty = hit ? livePty(hit.pane) : undefined;
      try { return pty?.bracketedPasteEnabled?.() === true; } catch { return false; }
    },

    /** True while the pane's PTY runs (a virtual or exited pane is shown but not live). */
    paneIsLive(paneId: string): boolean {
      const hit = resolve(paneId);
      return hit ? livePty(hit.pane) !== undefined || hit.pane.kind !== 'pty' && hit.pane.state !== 'exited' : false;
    },

    paneSize(paneId: string): { cols: number; rows: number } {
      return sizes.get(paneId) ?? { cols: DEFAULT_PANE_COLS, rows: DEFAULT_PANE_ROWS };
    },

    /** ELS-WHEEL-SCROLLBACK (OP #136704): the pane's own wheel lane — true while the live PTY's emulator is on an alternate
     *  screen tracking its own mouse, so a wheel belongs to the pane program as bytes (the els scrollback lane is empty there). */
    wheelPassthrough(ref: string): boolean {
      const hit = resolve(ref);
      const pty = hit ? livePty(hit.pane) : undefined;
      try { return pty?.wheelPassthrough?.() === true; } catch { return false; }
    },

    /** ELS-SCROLLUP-NO-SNAP: the live PTY's history line address (undefined = not known — no live PTY or an older holder). */
    historyLines(ref: string, view?: string): number | undefined {
      const hit = resolve(ref);
      const pty = hit ? livePty(hit.pane) : undefined;
      try { return pty?.historyLines?.(view); } catch { return undefined; }
    },

    /** ELS-WHEEL-HISTORY: the pane's wheel route from its live PTY's current modes ('host' when not known). */
    wheelRoute(ref: string): WheelRoute {
      const hit = resolve(ref);
      const pty = hit ? livePty(hit.pane) : undefined;
      try { return pty?.wheelRoute?.() ?? (pty?.wheelPassthrough?.() === true ? 'mouse-sgr' : 'host'); } catch { return 'host'; }
    },

    /** The live PTY's data stream (attach turns it into immediate frame pushes — UX #38884 ④). Virtual spectator tabs also push on patchVirtual. */
    onOutput(paneId: string, cb: (data: string) => void): { dispose(): void } | undefined {
      const hit = resolve(paneId);
      if (!hit) return undefined;
      const pty = livePty(hit.pane);
      if (pty) return pty.onOutput?.(cb);
      if (hit.pane.kind === 'harness-child' && hit.pane.state !== 'exited') {
        let subs = virtualOutputListeners.get(hit.pane.id);
        if (!subs) { subs = new Set(); virtualOutputListeners.set(hit.pane.id, subs); }
        subs.add(cb);
        return {
          dispose: () => {
            const cur = virtualOutputListeners.get(hit.pane.id);
            cur?.delete(cb);
            if (cur && cur.size === 0) virtualOutputListeners.delete(hit.pane.id);
          },
        };
      }
      return undefined;
    },

    /** The pane's id when `ref` names one (attach checks this before it opens a stream). */
    paneExists(ref: string): string | undefined {
      return resolve(ref)?.pane.id;
    },

    /** #38608 REVIEW must ① — the journal's answer to «which workspace holds this pane». A caller's workspace
     *  is a claim the executor checks against this truth; never the other way round. */
    tabOf(ref: string): string | undefined { return resolve(ref)?.tab.id; },

    workspaceOf(ref: string): { readonly id: string; readonly name: string } | undefined {
      const hit = resolve(ref);
      return hit ? { id: hit.ws.id, name: hit.ws.name } : undefined;
    },

    /** Render the owner's screen without changing pane activity or journal history. */
    async readScreen(ref: string, ansi = false): Promise<ElsResult> {
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els read: unknown pane ${ref}` };
      const pending = pendingExitScreens.get(hit.pane.id);
      if (pending) await pending;
      const pane = pending ? resolve(hit.pane.id)?.pane ?? hit.pane : hit.pane;
      return readPaneScreen(pane, livePty(pane), ansi);
    },

    async read(ref: string): Promise<ElsResult> {
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els read: unknown pane ${ref}` };
      const pty = livePty(hit.pane);
      if (!pty) return { exitCode: 0, message: unavailableScreen(hit.pane) };
      const screen = await readPaneScreen(hit.pane, pty, false);
      if (screen.exitCode !== 0) return screen;
      const saveError = patchLive(hit.pane.id, pty.id, { scrollback: screen.message, state: 'idle' });
      if (saveError) process.stderr.write(`els read: screen not saved: ${saveError}\n`);
      return { exitCode: 0, message: screen.message };
    },

    /**
     * ELS-GREP-PANES: every pane's last screen searched for a literal `pattern` — the owner's whole pane universe, in
     * the `list` order. A live PTY is rendered plainly (like `read`), an exited pane uses the saved scrollback; but
     * unlike `read` nothing is saved — a search is not a change — and a pane whose screen cannot be rendered is
     * reported in `errors`, never silently skipped. Exit 0 with `hits: []` means «nothing found», not a failure;
     * the empty pattern is a usage error (2). The federation half of the command (remote hosts, herdr rows) lives
     * in the CLI and reuses each host's read path.
     */
    async grep(pattern: string): Promise<ElsResult> {
      if (typeof pattern !== 'string' || pattern === '') return { exitCode: 2, message: 'els grep: needs a pattern' };
      const wsAt = (id: string): number => journal.workspaces.findIndex((row) => row.id === id);
      const tabAt = (id: string): number => journal.tabs.findIndex((row) => row.id === id);
      const ordered = journal.panes.map((pane, index) => ({ pane, index, tab: journal.tabs.find((row) => row.id === pane.tabId) }))
        .filter((row): row is { pane: Pane; index: number; tab: Tab } => row.tab !== undefined)
        .sort((a, b) => wsAt(a.tab.workspaceId) - wsAt(b.tab.workspaceId) || tabAt(a.tab.id) - tabAt(b.tab.id) || a.index - b.index);
      const hits: GrepHit[] = [];
      const errors: string[] = [];
      for (const { pane, tab } of ordered) {
        const ws = journal.workspaces.find((row) => row.id === tab.workspaceId);
        if (!ws) continue;
        const pty = livePty(pane);
        let screen: string;
        if (pty) {
          try { screen = await pty.renderScreen(); }
          catch (error) { errors.push(`els grep: cannot render ${pane.id}: ${message(error)}`); continue; }
        } else screen = pane.scrollback;
        hits.push(...grepScreens(pattern, [{ address: paneAddress(ws, tab, pane), screen }]));
      }
      return { exitCode: 0, message: JSON.stringify({ hits, errors }, null, 2) };
    },

    trackView(pane: string, socket: object) {
      const views = attachedViews.get(pane) ?? new Set<object>();
      attachedViews.set(pane, views);
      views.add(socket);
      return () => { if (views.delete(socket) && !views.size) attachedViews.delete(pane); };
    },
    /** ELS-PANE-STATUS: what the pane is doing (JSON PaneStatus) — read from the live PTY; unknown + reason otherwise. */
    async status(ref: string): Promise<ElsResult> {
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els status: unknown pane ${ref}` };
      const pty = livePty(hit.pane);
      let screen: string | undefined;
      if (pty) { try { screen = await pty.renderScreen(); } catch { screen = undefined; } }
      const fg = pty ? foregrounds.get(hit.pane.id) : undefined;
      // ELS-RUNTIME-ADAPTERS: the screen is read with the foreground runtime's own rules (unknown → every runtime's).
      const status = paneStatus({ pane: hit.pane.id, alive: pty !== undefined, exited: hit.pane.state === 'exited',
        screen, lastOutputAt: pty?.lastOutputAt?.(), now: now(), ...(fg ? { kind: fg.kind } : {}) });
      const reason = unavailableCwds.get(hit.pane.id);
      // LOOP-TAB-TALK: who wrote the newest bytes (epoch ms · absent = never since this server started)
      const person = personKeyAt.get(hit.pane.id); const machine = machineInputAt.get(hit.pane.id);
      const keys = { attached: attachedViews.has(hit.pane.id), ...(person === undefined ? {} : { personKeyAt: person }), ...(machine === undefined ? {} : { machineInputAt: machine }) };
      return { exitCode: 0, message: JSON.stringify(fg ? { ...status, kind: fg.kind, pid: fg.pid, ...keys } : reason ? { ...status, reason, ...keys } : { ...status, ...keys }) };
    },

    /** A live holder binding for the server-issued pane identity, never a client-supplied PID. */
    paneProcessBinding(paneId: string): { readonly pid: number; readonly generation: string; readonly start: string } | undefined {
      const pane = journal.panes.find(p => p.id === paneId);
      return pane ? livePty(pane)?.processBinding : undefined;
    },
    /** Live server-owned seat bindings, excluding panes whose process generation is not verified. */
    seatBindings(): { pane: string; seat: string; pid: number; generation: string; start: string }[] {
      return journal.panes.flatMap(pane => {
        const binding = livePty(pane)?.processBinding;
        const boundSeat = pane.seatIdentity ?? pane.ownerSeat;
        return boundSeat && binding ? [{ pane: pane.id, seat: boundSeat, ...binding }] : [];
      });
    },
    /** ELS-SIDE-SHELL-PTY-LOOP: what the last foreground probe saw in a live pane (eln · shell · other …), undefined when
     *  not probed (no live PTY, no known pid) — a map read, no listing. */
    foregroundKind(ref: string): string | undefined {
      const hit = resolve(ref);
      return hit && livePty(hit.pane) ? foregrounds.get(hit.pane.id)?.kind : undefined;
    },
    hasLivePanes(): boolean { return ptys.size > 0; },
    /** ELS-PANE-AGENT-DETECT: the live panes with a known shell pid (what the server probes). */
    shellPids(): { readonly pane: string; readonly pid: number }[] {
      return journal.panes.flatMap((pane) => { const pid = livePty(pane)?.pid; return pid ? [{ pane: pane.id, pid }] : []; });
    },
    /** Set what each probed pane runs now; panes not in `next` are forgotten. Returns the panes whose kind changed. */
    setForegrounds(next: ReadonlyMap<string, Foreground>): string[] {
      const changed = [...next].filter(([pane, fg]) => foregrounds.get(pane)?.kind !== fg.kind).map(([pane]) => pane);
      const forgotten = [...foregrounds.keys()].some((pane) => !next.has(pane));
      const previous = new Map(foregrounds);
      foregrounds.clear();
      for (const [pane, fg] of next) foregrounds.set(pane, fg);
      for (const pane of new Set([...previous.keys(), ...next.keys()])) {
        if (previous.get(pane)?.kind === 'eln' && (previous.get(pane)?.pid !== next.get(pane)?.pid || next.get(pane)?.kind !== 'eln')) agentTurns.delete(pane);
        if (previous.get(pane)?.pid !== next.get(pane)?.pid || previous.get(pane)?.kind !== next.get(pane)?.kind) foregroundCwds.delete(pane);
        cwdSubscriptions.get(pane)?.foregroundChanged();
      }
      if (changed.length > 0 || forgotten) notifyChange();
      return changed;
    },

    /** A verified pane reports its own ordered turn/state events; no screen text is inspected. */
    agentEvent(pane: string, frame: AgentEventFrame): ElsResult {
      if (!resolve(pane) || !livePty(resolve(pane)!.pane)) return { exitCode: 1, message: 'event: pane is not live' };
      const prior = agentTurns.get(pane);
      if (prior && ((frame.sid === prior.sid && frame.seq <= prior.seq) || (frame.sid !== prior.sid && prior.old.has(frame.sid))))
        return { exitCode: 1, message: 'event: stale sequence' };
      const old = prior?.old ?? new Set<string>();
      if (prior && frame.sid !== prior.sid) old.add(prior.sid);
      const event = frame.event;
      const sameSender = prior?.sid === frame.sid;
      const turnId = event.kind === 'turn' ? event.phase === 'start' ? event.id : sameSender && prior?.turnId === event.id ? undefined : prior?.turnId : sameSender ? prior?.turnId : undefined;
      const state: PaneState | undefined = event.kind === 'turn' ? event.phase === 'start' ? 'working' : sameSender && prior?.turnId === event.id ? 'idle' : prior?.state
        : event.kind === 'state' ? event.state === 'waiting-input' ? 'blocked' : event.state === 'exited' || event.state === 'done' ? 'idle' : event.state
        : event.kind === 'release' ? undefined : sameSender ? prior?.state : undefined;
      // SEAT-STATE-ENUM: a code report is kept as sent; a turn edge or a codeless state word replaces it; meta/notice keep it.
      const seat: ReportedSeat | undefined = event.kind === 'state' ? event.code
        // The same state and reason again (a new wording) keeps its first time: `since` follows the code, not the text.
        ? { state: event.code, ...(event.reason ? { reason: event.reason } : {}), ...(event.detail ? { detail: event.detail } : {}),
            at: sameSender && prior?.seat?.state === event.code && prior.seat.reason === event.reason ? prior.seat.at : frame.at } : undefined
        : event.kind === 'turn' || event.kind === 'release' ? undefined : sameSender ? prior?.seat : undefined;
      const waitingInput = event.kind === 'state' ? event.state === 'waiting-input' && !event.code
        : event.kind === 'turn' || event.kind === 'release' ? false : sameSender ? prior?.waitingInput === true : false;
      const model = event.kind === 'meta' && event.model ? event.model : sameSender ? prior?.model : undefined;
      // DEMO-FANOUT-LIVE-OP-SEAT: finished turns per pane (any sender of this pane) — a worker child counts as done after its first.
      const turnEnded = event.kind === 'turn' && event.phase !== 'start' && sameSender && prior?.turnId === event.id;
      const turnsDone = (prior?.turnsDone ?? 0) + (turnEnded ? 1 : 0);
      agentTurns.set(pane, { sid: frame.sid, seq: frame.seq, state, turnId, old, ...(seat ? { seat } : {}), ...(waitingInput ? { waitingInput } : {}), ...(model ? { model } : {}), ...(turnsDone > 0 ? { turnsDone } : {}) });
      const reportedState = mapAgentEventToWorkerState(event);
      if (reportedState) reportWorkerStateSafe(pane, `${frame.sid}:${frame.seq}`, reportedState);
      if (event.kind === 'meta' && event.title) applySelfTitle(pane, event.title);
      notifyChange();
      return { exitCode: 0, message: 'event: accepted' };
    },

    /** Submit one intact paste, then report whether this PTY displayed a new running turn. */
    async sendVerified(ref: string, text: string, requireEmpty = false): Promise<ElsResult> {
      if (!text || text.includes('\x1b') || text.includes('\x00')) return { exitCode: 2, message: 'els send: empty text or unsupported control character; not sent' };
      const first = resolve(ref);
      if (!first) return { exitCode: 1, message: `els send: unknown pane ${ref}` };
      if (first.ws.name === POPUP_WS) return popupInputRefused;
      return serialized(first.pane.id, async () => {
        const hit = resolve(first.pane.id);
        const pty = hit && livePty(hit.pane);
        if (!hit || !pty) return { exitCode: 1, message: `els send: pane ${first.pane.id} has no live pty` };
        let before: string;
        try { before = await pty.renderScreen(); }
        catch (error) { return { exitCode: 1, message: `els send: cannot inspect pane, not sent: ${message(error)}` }; }
        if (hitlApprovalPending(before)) return { exitCode: 1, message: 'els send: HITL approval pending; authenticated human attach key required' };
        if (tuiNeedsPaste(hit.pane, pty, before)) return { exitCode: 1, message: 'els send: TUI paste mode not confirmed; not sent' };
        if (turnStarted(before)) return { exitCode: 1, message: `els send: ${hit.pane.id} is already running, not sent` };
        if (requireEmpty) {
          const view = paneStatus({ pane: hit.pane.id, alive: true, exited: false, screen: before, lastOutputAt: pty.lastOutputAt?.(), now: now() });
          // STUCK-HAND-DETECTION ②: a blocked pane (✋ · question) is exactly the one an answer is sent to — its empty prompt takes it ·
          // an approval menu never (typed text ⊕ Enter would approve whatever it asks)
          if ((view.state !== 'idle' && !(view.state === 'blocked' && view.waitsFor !== 'approval')) || view.inputEmpty !== true) return { exitCode: 1, message: `els send: pane not idle with empty input; not sent (${view.reason})` };
        }
        if (!livePty(hit.pane)) return { exitCode: 1, message: `els send: ${hit.pane.id} exited, not sent` };
        const pasteMode = pty.bracketedPasteEnabled?.() === true;
        if (!pty.writeAll) return { exitCode: 1, message: 'els send: PTY cannot verify complete writes; not sent' };
        // JUD-B #103319 must: without bracketed paste the shell reads every byte as typed — a line break inside the text
        // would submit more than one command and a control byte (Ctrl-C/D …) would be a signal. Plain mode takes one line
        // only (a trailing line break is the Enter it adds anyway); anything else is refused before a byte is written.
        const line = text.replace(/[\r\n]+$/, '');
        if (!pasteMode && /[yY]/.test(line)) return { exitCode: 1, message: 'els send: safe paste mode not confirmed for approval letter; not sent' };
        if (!pasteMode && PLAIN_UNSAFE.test(line)) return { exitCode: 2, message: 'els send: plain 모드는 한 줄 텍스트만 — 줄바꿈·제어 문자가 있어 보내지 않음 (bracketed paste 를 켠 pane 에선 여러 줄 가능)' };
        const submitted = pasteMode ? `\x1b[200~${text}\x1b[201~\r` : `${line}\r`;
        try { await pty.writeAll(submitted); }
        catch (error) { return { exitCode: 1, message: `els send: write failed; delivery unknown: ${message(error)}` }; }
        if (!pasteMode) {
          const saveError = patchLive(hit.pane.id, pty.id, { state: 'working' });
          return { exitCode: 0, message: `els send: ${hit.pane.id} submitted ${text.length} chars; mode=plain; turn start unverified${saveError ? ` (state not saved: ${saveError})` : ''}` };
        }
        for (let attempt = 0; attempt < 30; attempt++) { // 3 seconds, inside the client request timeout.
          await new Promise<void>(resolve => setTimeout(resolve, 100));
          if (!livePty(hit.pane)) return { exitCode: 1, message: `els send: ${hit.pane.id} exited after submit; turn start unknown` };
          try {
            const screen = await pty.renderScreen();
            if (turnStarted(screen)) {
              const saveError = patchLive(hit.pane.id, pty.id, { state: 'working' });
              return { exitCode: 0, message: `els send: ${hit.pane.id} submitted ${text.length} chars; turn started${saveError ? ` (state not saved: ${saveError})` : ''}` };
            }
            // D10: the turn already finished before the busy marker could be observed (fast turn).
            if (TURN_DONE_HINT.test(screen) && !TURN_DONE_HINT.test(before)) {
              return { exitCode: 0, message: `els send: ${hit.pane.id} submitted ${text.length} chars; turn started (already completed before the busy marker could be observed)` };
            }
          } catch (error) { return { exitCode: 1, message: `els send: submitted; turn start unknown: ${message(error)}` }; }
        }
        return { exitCode: 1, message: `els send: ${hit.pane.id} submitted; turn start not observed (do not blindly retry)` };
      });
    },

    /** Submit only an exact, still-unsubmitted prompt line. Never append text or act on a human draft. */
    async submitExisting(ref: string, expected: string): Promise<ElsResult> {
      const notSent = (exitCode: 1 | 2, why: string): ElsResult => ({ exitCode, message: `els submit: ${why}; not sent`, wrote: false });
      if (!expected || expected.length > 512 || /[\r\n\x1b\x00]/.test(expected)) return notSent(2, 'invalid expected line');
      const first = resolve(ref);
      if (!first || first.ws.name === POPUP_WS) return notSent(1, 'pane unavailable');
      return serialized(first.pane.id, async () => {
        const hit = resolve(first.pane.id);
        const pty = hit && livePty(hit.pane);
        if (!hit || !pty) return notSent(1, 'pane has no live pty');
        let before: string;
        try { before = await pty.renderScreen(); }
        catch (error) { return notSent(1, `cannot inspect pane (${message(error)})`); }
        const fg = foregrounds.get(hit.pane.id);
        const view = paneStatus({ pane: hit.pane.id, alive: true, exited: false, screen: before,
          lastOutputAt: pty.lastOutputAt?.(), now: now(), ...(fg ? { kind: fg.kind } : {}) });
        if (hitlApprovalPending(before) || turnStarted(before) || view.state !== 'idle' || view.inputTextTruncated || view.inputText !== expected)
          return notSent(1, 'prompt is not idle with the exact expected line');
        if (!pty.writeAll || livePty(hit.pane) !== pty) return notSent(1, 'pane changed or complete write unavailable');
        try { await pty.writeAll('\r'); }
        catch (error) { return { exitCode: 1, message: `els submit: Enter write failed; delivery unknown: ${message(error)}`, wrote: true }; }
        for (let attempt = 0; attempt < 30; attempt++) {
          await new Promise<void>(resolve => setTimeout(resolve, 100));
          if (livePty(hit.pane) !== pty) return { exitCode: 1, message: 'els submit: pane exited after Enter; turn start unknown', wrote: true };
          try {
            const screen = await pty.renderScreen();
            if (turnStarted(screen) || (TURN_DONE_HINT.test(screen) && !TURN_DONE_HINT.test(before))) {
              const saveError = patchLive(hit.pane.id, pty.id, { state: 'working' });
              return { exitCode: 0, message: `els submit: ${hit.pane.id} turn started${saveError ? ` (state not saved: ${saveError})` : ''}`, wrote: true };
            }
          } catch (error) { return { exitCode: 1, message: `els submit: turn start unknown: ${message(error)}`, wrote: true }; }
        }
        return { exitCode: 1, message: 'els submit: Enter sent; turn start not observed', wrote: true };
      });
    },

    async send(ref: string, rawText: string, popup?: { enter: boolean; grant: () => boolean; requireUnchanged?: number }): Promise<ElsResult> {
      if (typeof rawText !== 'string' || SEND_TEXT_CONTROL.test(rawText)) return { exitCode: 2, message: 'els send: control byte refused; nothing sent' };
      if (popup && Buffer.byteLength(rawText) > MAX_INPUT_BYTES) return { exitCode: 2, message: 'Terminal input is too long.' };
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els send: unknown pane ${ref}` };
      return serialized(hit.pane.id, async () => {
        const current = resolve(hit.pane.id);
        const pty = current && livePty(current.pane);
        if (!current || !pty) return { exitCode: 1, message: `els send: pane ${hit.pane.id} has no live pty (restart restores cwd only)` };
        const refusal = await machineInputRefusal(current.pane, pty, true);
        if (refusal) return { exitCode: 1, message: `els send: ${refusal}; nothing sent` };
        if (livePty(current.pane) !== pty) return { exitCode: 1, message: 'els send: pane changed; nothing sent' };
        if (popup?.requireUnchanged !== undefined && (this.popupInputVersion(hit.pane.id) !== popup.requireUnchanged || popupControllers.has(hit.pane.id)))
          return { exitCode: 1, message: 'Input changed or a person has control. Check the popup terminal before retrying.' };
        if (popup && (current.ws.name !== POPUP_WS || !popup.grant()))
          return { exitCode: 1, message: 'Enter is not permitted for this popup terminal. Use --no-enter to prepare input.' };
        const text = popup ? rawText : clean(rawText);
        try {
          const paste = machinePaste(current.pane, pty, text, popup?.enter === true);
          if (popup?.requireUnchanged !== undefined && pty.bracketedPasteEnabled?.() !== true)
            return { exitCode: 1, message: 'The popup terminal is not accepting shell input. Type the command directly.' };
          // A checked command replaces any previous draft before Enter.
          pty.write((popup?.requireUnchanged === undefined ? '' : '\x05\x15') + paste);
        }
        catch (error) { return { exitCode: 1, message: `els send: ${message(error)}` }; }
        if (current.ws.name === POPUP_WS) rawInputVersion.set(current.pane.id, (rawInputVersion.get(current.pane.id) ?? 0) + 1);
        markMachine(current.pane.id);
        const saveError = patchLive(current.pane.id, pty.id, { state: 'working' });
        return { exitCode: 0, message: `els send: ${current.pane.id} ${text.length} chars${saveError ? ` (state not saved: ${saveError})` : ''}` };
      });
    },

    /**
     * ELS-INPUT-FAST-PATH: one typed key from an authenticated attach reaches the PTY ahead of everything else the
     * server may be doing for that pane. No screen render, no pane lock (it can never queue behind a `do` delivery),
     * no synchronous disk write. The attach's door already verified the principal, and HITL protection lives in
     * `machineInput`'s guarded lane: the caller routes approval letters and control bytes back there, so this lane
     * is a write for everything else. Ordering is preserved by the write itself.
     */
    machineFastInput(ref: string, bytes: string): ElsResult | { redirectToGuard: true } {
      if (typeof bytes !== 'string') return { exitCode: 2, message: 'els input: bytes must be a string' };
      if (Buffer.byteLength(bytes, 'utf8') > MAX_INPUT_BYTES) return { exitCode: 2, message: `els input: more than ${MAX_INPUT_BYTES} bytes at once` };
      if (!bytes) return { exitCode: 0, message: '' };
      // An approval letter or a control byte always takes the guarded machine lane (HITL protection).
      const plain = /[\r\n]$/.test(bytes) ? bytes.slice(0, -1) : bytes;
      if (SEND_TEXT_CONTROL.test(plain) || /[yY]/.test(plain)) return { redirectToGuard: true };
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els input: unknown pane ${ref}` };
      if (hit.ws.name === POPUP_WS) return popupInputRefused;
      const pty = livePty(hit.pane);
      if (!pty) return { exitCode: 1, message: `els input: ${hit.pane.id} is not running` };
      try { pty.write(bytes); } catch (error) { return { exitCode: 1, message: `els input: ${message(error)}` }; }
      rawInputVersion.set(hit.pane.id, (rawInputVersion.get(hit.pane.id) ?? 0) + 1);
      lastDelivery.set(hit.pane.id, now());
      markMachine(hit.pane.id);
      return { exitCode: 0, message: '' };
    },

    /** One-shot socket input is machine input. Only the authenticated attach stream calls raw input(). */
    async machineInput(ref: string, bytes: string, allowBusyInterrupt = false): Promise<ElsResult> {
      if (typeof bytes !== 'string') return { exitCode: 2, message: 'els input: bytes must be a string' };
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els input: unknown pane ${ref}` };
      if (hit.ws.name === POPUP_WS) return popupInputRefused;
      return serialized(hit.pane.id, async () => {
        const current = resolve(hit.pane.id);
        const pty = current && livePty(current.pane);
        if (!current || !pty) return { exitCode: 1, message: `els input: pane ${hit.pane.id} is not running` };
        const refusal = await machineInputRefusal(current.pane, pty, !allowBusyInterrupt);
        if (refusal) return { exitCode: 1, message: `els input: ${refusal}; nothing sent` };
        if (allowBusyInterrupt && bytes === '\x1b') return this.input(current.pane.id, bytes);
        const pasteMode = pty.bracketedPasteEnabled?.() === true;
        if (pasteMode) {
          const enter = bytes.endsWith('\r');
          const text = enter ? bytes.slice(0, -1) : bytes;
          if (text && !SEND_TEXT_CONTROL.test(text)) return this.input(current.pane.id, machinePaste(current.pane, pty, text, enter));
          // Pure editing keys may still be sent, but raw control mixtures and approval letters
          // cannot bypass the send-keys allowlist by addressing the socket directly.
          if (/^(?:\r|\t|\x7f|\x1b\[(?:[ABCDHFZ]|3~|5~|6~))+$/.test(bytes)) return this.input(current.pane.id, bytes);
          return { exitCode: 2, message: 'els input: unsupported control byte on TUI machine path; not sent' };
        }
        const plain = /[\r\n]$/.test(bytes) ? bytes.slice(0, -1) : bytes;
        if (!SEND_TEXT_CONTROL.test(plain) && !/[yY]/.test(plain)) return this.input(current.pane.id, bytes);
        if (/^(?:\r|\n|\t|\x7f|\x1b\[(?:[ABCDHFZ]|3~|5~|6~))+$/.test(bytes)) return this.input(current.pane.id, bytes);
        return { exitCode: 2, message: 'els input: control sequence or approval letter needs safe paste mode; not sent' };
      });
    },

    /**
     * `do`: type a line into a live pane on behalf of `from`, marked «⇢ from · text» and submitted with Enter.
     * Control characters are dropped. If the pane's turn is running (or lines are already waiting) the line is queued
     * in order — it never overwrites a running turn — and `drain` delivers it when the screen is idle.
     * If the busy check itself fails the line is NOT sent (fail closed).
     */
    async do(ref: string, rawText: string, rawFrom: string, audit?: QueueAudit, validate?: () => Promise<boolean>): Promise<ElsResult> {
      const text = clean(rawText);
      const from = clean(rawFrom).slice(0, 64) || 'unknown';
      if (!text) return { exitCode: 2, message: 'els do: text is empty' };
      if (text.length > MAX_DO_CHARS) return { exitCode: 2, message: `els do: text is longer than ${MAX_DO_CHARS} chars` };
      const first = resolve(ref);
      if (!first) return { exitCode: 1, message: `els do: unknown pane ${ref}` };
      if (first.ws.name === POPUP_WS) return popupInputRefused;
      // Concurrent `do` to one pane run one after another: the first may deliver, the next sees it and queues behind it.
      return serialized(first.pane.id, async () => {
        const hit = resolve(first.pane.id);
        if (!hit) return { exitCode: 1, message: `els do: unknown pane ${ref}` };
        const pty = livePty(hit.pane);
        if (!pty) return { exitCode: 1, message: `els do: pane ${hit.pane.id} has no live pty (restart restores cwd only)` };
        // ELS-POD-TAB (출처: seat-state/OP/orders/WORKER-MIGRATION-PHASE1-1119.md 45행): a pod pane is steered by
        // control inbox memos — a soft note beside the pod's stream, never PTY bytes into it (the stream is the
        // pod's own log, not a prompt). Accepted INTO the pane's control inbox — persisted in the journal (it
        // survives a restart), bounded to the newest POD_INBOX_MAX, stamped by this server's clock and surfaced by
        // `ls` — and never rendered, never queued, never injected.
        if (hit.pane.place?.runtime === 'pod') {
          const inbox = [...(hit.pane.inbox ?? []).slice(-(POD_INBOX_MAX - 1)), { from, at: now(), text }];
          const saveError = persist(patchPane(journal, hit.pane.id, { inbox }));
          if (saveError) return { exitCode: 1, message: `els do: ${hit.pane.id} memo not stored: ${saveError}` };
          return { exitCode: 0, message: `els do: ${hit.pane.id} memo ${text.length} chars from ${from} (pod pane — control inbox memo, no PTY injection)` };
        }
        const approvalRefusal = await machineInputRefusal(hit.pane, pty);
        if (approvalRefusal) return { exitCode: 1, message: `els do: ${approvalRefusal}; not sent` };
        // A raw attach input can arrive while screen inspection or authorization awaits.
        const inputVersion = rawInputVersion.get(hit.pane.id) ?? 0;
        // Waiting lines, or a line delivered a moment ago (the screen may not show «Turn running» yet), mean busy.
        let busy = queues.has(hit.pane.id) || now() - (lastDelivery.get(hit.pane.id) ?? -Infinity) < QUEUE_SETTLE_MS;
        if (!busy) {
          try { busy = BUSY_SCREEN.test(await pty.renderScreen()); }
          catch (error) { return { exitCode: 1, message: `els do: cannot check whether ${hit.pane.id} is busy, not sent: ${message(error)}` }; }
        }
        if (busy) {
          // The pane may have exited while its screen was being rendered.
          const queue = queues.get(hit.pane.id) ?? [];
          if (!livePty(hit.pane)) return { exitCode: 1, message: `els do: pane ${hit.pane.id} ended before the line was queued` };
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: `els do: ${hit.pane.id} already has ${MAX_QUEUE} lines waiting, not queued` };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els do: not queued (audit not writable)' };
          queues.set(hit.pane.id, [...queue, { from, text, audit, validate }]);
          return { exitCode: 0, queued: queue.length + 1, message: `els do: queued ${queue.length + 1} for ${hit.pane.id} (turn running)` };
        }
        // Idle: a queue may have appeared while the screen was rendering (a drain cannot, but stay safe) — then go behind it.
        if (queues.has(hit.pane.id)) {
          const queue = queues.get(hit.pane.id)!;
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: `els do: ${hit.pane.id} already has ${MAX_QUEUE} lines waiting, not queued` };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els do: not queued (audit not writable)' };
          queues.set(hit.pane.id, [...queue, { from, text, audit, validate }]);
          return { exitCode: 0, queued: queue.length + 1, message: `els do: queued ${queue.length + 1} for ${hit.pane.id}` };
        }
        if (validate && !(await validate().catch(() => false))) return { exitCode: 1, message: 'els do: authorization changed, not sent' };
        let stillIdle = false;
        try { stillIdle = !BUSY_SCREEN.test(await pty.renderScreen()); } catch { /* defer */ }
        const current = journal.panes.find((row) => row.id === hit.pane.id);
        if (!current || livePty(current) !== pty) return { exitCode: 1, message: `els do: pane ${hit.pane.id} ended before the line was sent` };
        if (!stillIdle || (rawInputVersion.get(hit.pane.id) ?? 0) !== inputVersion) {
          const queue = queues.get(hit.pane.id) ?? [];
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: `els do: ${hit.pane.id} already has ${MAX_QUEUE} lines waiting, not queued` };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els do: not queued (audit not writable)' };
          queues.set(hit.pane.id, [...queue, { from, text, audit, validate }]);
          return { exitCode: 0, queued: queue.length + 1, message: `els do: queued ${queue.length + 1} for ${hit.pane.id} (input changed)` };
        }
        const final = await finalAuthorization(pty, validate);
        if (!final.allowed) return { exitCode: 1, message: 'els do: authorization changed, not sent' };
        const finalRefusal = await machineInputRefusal(current, pty);
        if (finalRefusal) return { exitCode: 1, message: `els do: ${finalRefusal}; not sent` };
        if (livePty(current) !== pty) return { exitCode: 1, message: 'els do: pane changed, not sent' };
        if (final.changed || (rawInputVersion.get(hit.pane.id) ?? 0) !== inputVersion) {
          const queue = queues.get(hit.pane.id) ?? [];
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: 'els do: queue full, not sent' };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els do: not queued (audit not writable)' };
          queues.set(hit.pane.id, [...queue, { from, text, audit, validate }]);
          return { exitCode: 0, queued: queue.length + 1, message: 'els do: queued after target changed' };
        }
        return deliver(current, pty, from, text);
      });
    },

    /**
     * `input`: type a line into a live pane as the person at the keyboard would — no «⇢» marker, submitted with
     * Enter (OP #17 OP-DIRECT-SEAT-INPUT; the control door lets only OP and RES-INFRA reach this). Same rules as
     * `do`: one line, no control characters, queued while the pane's turn runs, fail closed.
     */
    async inputLine(ref: string, rawText: string, rawFrom: string, audit?: QueueAudit, validate?: () => Promise<boolean>): Promise<ElsResult> {
      const text = clean(rawText);
      const from = clean(rawFrom).slice(0, 64) || 'unknown';
      if (!text) return { exitCode: 2, message: 'els input: text is empty' };
      if (text.length > MAX_DO_CHARS) return { exitCode: 2, message: `els input: text is longer than ${MAX_DO_CHARS} chars` };
      const first = resolve(ref);
      if (!first) return { exitCode: 1, message: `els input: unknown pane ${ref}` };
      if (first.ws.name === POPUP_WS) return popupInputRefused;
      return serialized(first.pane.id, async () => {
        const hit = resolve(first.pane.id);
        if (!hit) return { exitCode: 1, message: `els input: unknown pane ${ref}` };
        const pty = livePty(hit.pane);
        if (!pty) return { exitCode: 1, message: `els input: pane ${hit.pane.id} has no live pty (restart restores cwd only)` };
        const approvalRefusal = await machineInputRefusal(hit.pane, pty);
        if (approvalRefusal) return { exitCode: 1, message: `els input: ${approvalRefusal}; nothing sent` };
        const inputVersion = rawInputVersion.get(hit.pane.id) ?? 0;
        let busy = queues.has(hit.pane.id) || now() - (lastDelivery.get(hit.pane.id) ?? -Infinity) < QUEUE_SETTLE_MS;
        if (!busy) {
          try { busy = BUSY_SCREEN.test(await pty.renderScreen()); }
          catch (error) { return { exitCode: 1, message: `els input: cannot check whether ${hit.pane.id} is busy, not sent: ${message(error)}` }; }
        }
        if (busy) {
          // The pane may have exited while its screen was being rendered.
          const queue = queues.get(hit.pane.id) ?? [];
          if (!livePty(hit.pane)) return { exitCode: 1, message: `els input: pane ${hit.pane.id} ended before the line was queued` };
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: `els input: ${hit.pane.id} already has ${MAX_QUEUE} lines waiting, not queued` };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els input: not queued (audit not writable)' };
          const at = queue.findIndex((item) => !item.typed);
          const index = at < 0 ? queue.length : at;
          queues.set(hit.pane.id, [...queue.slice(0, index), { from, text, typed: true, audit, validate }, ...queue.slice(index)]);
          return { exitCode: 0, queued: queue.length + 1, message: `els input: queued ${queue.length + 1} for ${hit.pane.id} (turn running; memory only, not yet delivered)` };
        }
        // Idle: a queue may have appeared while the screen was rendering (a drain cannot, but stay safe) — then go behind it.
        if (queues.has(hit.pane.id)) {
          const queue = queues.get(hit.pane.id)!;
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: `els input: ${hit.pane.id} already has ${MAX_QUEUE} lines waiting, not queued` };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els input: not queued (audit not writable)' };
          const at = queue.findIndex((item) => !item.typed);
          const index = at < 0 ? queue.length : at;
          queues.set(hit.pane.id, [...queue.slice(0, index), { from, text, typed: true, audit, validate }, ...queue.slice(index)]);
          return { exitCode: 0, queued: queues.get(hit.pane.id)!.length, message: `els input: queued ${queues.get(hit.pane.id)!.length} for ${hit.pane.id} (memory only, not yet delivered)` };
        }
        if (validate && !(await validate().catch(() => false))) return { exitCode: 1, message: 'els input: authorization changed, not sent' };
        let stillIdle = false;
        try { stillIdle = !BUSY_SCREEN.test(await pty.renderScreen()); } catch { /* defer */ }
        const current = journal.panes.find((row) => row.id === hit.pane.id);
        if (!current || livePty(current) !== pty) return { exitCode: 1, message: `els input: pane ${hit.pane.id} ended before the line was sent` };
        if (!stillIdle || (rawInputVersion.get(hit.pane.id) ?? 0) !== inputVersion) {
          const queue = queues.get(hit.pane.id) ?? [];
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: `els input: ${hit.pane.id} already has ${MAX_QUEUE} lines waiting, not queued` };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els input: not queued (audit not writable)' };
          const at = queue.findIndex(item => !item.typed);
          const index = at < 0 ? queue.length : at;
          queues.set(hit.pane.id, [...queue.slice(0, index), { from, text, typed: true, audit, validate }, ...queue.slice(index)]);
          return { exitCode: 0, queued: queue.length + 1, message: `els input: queued ${queue.length + 1} for ${hit.pane.id} (input changed; memory only, not yet delivered)` };
        }
        const final = await finalAuthorization(pty, validate);
        if (!final.allowed) return { exitCode: 1, message: 'els input: authorization changed, not sent' };
        const finalRefusal = await machineInputRefusal(current, pty);
        if (finalRefusal) return { exitCode: 1, message: `els input: ${finalRefusal}; nothing sent` };
        if (livePty(current) !== pty) return { exitCode: 1, message: 'els input: pane changed, not sent' };
        if (final.changed || (rawInputVersion.get(hit.pane.id) ?? 0) !== inputVersion) {
          const queue = queues.get(hit.pane.id) ?? [];
          if (queue.length >= MAX_QUEUE) return { exitCode: 1, message: 'els input: queue full, not sent' };
          if (audit && !audit('queued')) return { exitCode: 1, message: 'els input: not queued (audit not writable)' };
          const at = queue.findIndex(item => !item.typed);
          const index = at < 0 ? queue.length : at;
          queues.set(hit.pane.id, [...queue.slice(0, index), { from, text, typed: true, audit, validate }, ...queue.slice(index)]);
          return { exitCode: 0, queued: queue.length + 1, message: 'els input: queued after target changed' };
        }
        return deliverTyped(current, pty, text);
      });
    },

    /** Deliver the next waiting `do` line to every pane that is idle again. Called on a timer by the server. */
    async drain(): Promise<void> {
      await Promise.all([...queues.keys()].map((paneId) => drainPane(paneId)));
    },

    /** Lines waiting per pane (tests and status). */
    queued(ref: string): number {
      const hit = resolve(ref);
      return hit ? queues.get(hit.pane.id)?.length ?? 0 : 0;
    },

    /**
     * `close`: stop the pane's PTY (if live) and remove the pane — and its tab when it was the tab's last pane — from
     * the journal. The workspace stays (close it with `closeWorkspace`). A failed save is reported; memory keeps the change.
     */
    closeDuplicate(ref: string, guard: { keep: string; seat: string; idleMs: number }): ElsResult {
      const hit = resolve(ref), canonical = typeof guard.keep === 'string' && resolve(guard.keep);
      const { seat, idleMs } = guard;
      if (!hit || !canonical || hit.pane.id !== ref || canonical.pane.id !== guard.keep || hit.pane.id === canonical.pane.id || !seat || paneSeat(hit.pane) !== seat ||
        paneSeat(canonical.pane) !== seat || !livePty(canonical.pane) || !livePty(hit.pane) ||
        !Number.isSafeInteger(idleMs) || idleMs <= 0 || attachedViews.has(hit.pane.id) ||
        now() - Math.max(openedAt.get(hit.pane.id) ?? Infinity, personKeyAt.get(hit.pane.id) ?? 0,
          machineInputAt.get(hit.pane.id) ?? 0) < idleMs)
        return { exitCode: 1, message: 'Duplicate identity, attachment or idle guard refused' };
      return this.close(hit.pane.id, 'HEAL idle duplicate');
    },

    close(ref: string, reason?: string): ElsResult {
      const hit = resolve(ref);
      if (!hit) return { exitCode: 1, message: `els close: unknown pane ${ref}` };
      const paneId = hit.pane.id;
      openedAt.delete(paneId);
      popupControllers.delete(paneId);
      const pty = ptys.get(paneId);
      unwatchCwd(paneId);
      unavailableCwds.delete(paneId);
      ptys.delete(paneId);
      dropTileCache(paneId);
      discardQueue(paneId, 'pane closed');
      invokePodStop(hit.pane, reason);
      const podHandle = podWorkers.get(paneId);
      if (podHandle) {
        podWorkers.delete(paneId);
        podHandle.markStopped(reason ?? 'pane closed');
      }
      if (pty) { try { pty.kill(); } catch { /* already gone */ } }
      deps.onPaneClosed?.(paneId); // OP #128343: 발급 토큰 회수
      if (hit.pane.kind === 'harness-child') {
        virtualOutputListeners.delete(paneId);
        deps.onVirtualClosed?.(paneId);
      } else {
        reportWorkerClose(hit.pane);
      }
      const panes = journal.panes.filter((row) => row.id !== paneId);
      const tabs = panes.some((row) => row.tabId === hit.tab.id) ? journal.tabs : journal.tabs.filter((row) => row.id !== hit.tab.id);
      const saveError = persist({ ...journal, panes, tabs });
      return { exitCode: 0, message: `els close: ${paneId}${saveError ? ` (not saved yet: ${saveError})` : ''}` };
    },

    /** `close` for every pane of a workspace, then the workspace itself. */
    closeWorkspace(ref: string): ElsResult {
      const ws = findWorkspace(journal, ref);
      if (!ws) return { exitCode: 1, message: `els workspace close: unknown workspace ${ref}` };
      const tabIds = new Set(journal.tabs.filter((tab) => tab.workspaceId === ws.id).map((tab) => tab.id));
      const doomed = journal.panes.filter((pane) => tabIds.has(pane.tabId));
      for (const pane of doomed) {
        const pty = ptys.get(pane.id);
        unwatchCwd(pane.id);
        unavailableCwds.delete(pane.id);
        ptys.delete(pane.id);
        dropTileCache(pane.id);
        discardQueue(pane.id, 'workspace closed');
        invokePodStop(pane, 'workspace closed');
        const podHandle = podWorkers.get(pane.id);
        if (podHandle) {
          podWorkers.delete(pane.id);
          podHandle.markStopped('workspace closed');
        }
        if (pty) { try { pty.kill(); } catch { /* already gone */ } }
        deps.onPaneClosed?.(pane.id); // OP #128343: 발급 토큰 회수
        if (pane.kind === 'harness-child') {
          virtualOutputListeners.delete(pane.id);
          deps.onVirtualClosed?.(pane.id);
        } else {
          reportWorkerClose(pane);
        }
      }
      const saveError = persist({ ...journal, workspaces: journal.workspaces.filter((row) => row.id !== ws.id),
        tabs: journal.tabs.filter((tab) => tab.workspaceId !== ws.id), panes: journal.panes.filter((pane) => !tabIds.has(pane.tabId)) });
      return { exitCode: 0, message: `els workspace close: ${ws.id} (${doomed.length} panes)${saveError ? ` (not saved yet: ${saveError})` : ''}` };
    },

    /**
     * A tab that has no PTY: a child component (sub-agent, harness child, graph node, mission, background shell) shown
     * live. Output is appended with `appendVirtual`; the tab goes away with `closeVirtual`. `start()` drops these (a
     * child does not outlive the server that watched it).
     */
    openVirtual(input: { readonly ws: string; readonly cwd: string; readonly title: string; readonly text: string;
      readonly parentPane?: string; readonly ownerSeat?: string; readonly capsuleWorkerId?: string }): ElsResult {
      try {
        const taken = journalIds(journal);
        const existing = findWorkspace(journal, input.ws);
        const ws: Workspace = existing ?? { id: freshId('w', taken), name: input.ws, rootCwd: input.cwd, purpose: '', host: 'local' };
        const tabId = freshId('t', taken);
        const paneId = freshId('p', taken);
        const tab: Tab = { id: tabId, workspaceId: ws.id, label: input.title, focusPaneId: paneId };
        const pane: Pane = { id: paneId, tabId, kind: 'harness-child', title: input.title, cwd: input.cwd, command: [],
          state: 'working', restore: 'none', ptyId: '', scrollback: input.text,
          ...(input.parentPane ? { parentPane: input.parentPane } : {}),
          ...(input.ownerSeat ? { ownerSeat: input.ownerSeat } : {}),
          ...(input.capsuleWorkerId ? { capsuleWorkerId: input.capsuleWorkerId } : {}) };
        // A child tab has no PTY to lose, so a failed save keeps the tab in memory (the next save writes it) and says so.
        const saveError = persist(addPane(addTab(existing ? journal : upsertWorkspace(journal, ws), tab), pane));
        if (saveError) process.stderr.write(`els child: tab ${paneId} not saved yet: ${saveError}\n`);
        return { exitCode: 0, message: JSON.stringify({ address: paneAddress(ws, tab, pane), pane: paneId }) };
      } catch (error) { return { exitCode: 1, message: `els child: ${message(error)}` }; }
    },

    /** Change a virtual tab's text, title or state. Unknown or PTY-backed panes are refused. */
    patchVirtual(paneId: string, patch: { readonly text?: string; readonly title?: string; readonly state?: PaneState }): ElsResult {
      const pane = journal.panes.find((row) => row.id === paneId);
      if (!pane || pane.kind !== 'harness-child') return { exitCode: 1, message: `els child: unknown child tab ${paneId}` };
      const next = patchPane(journal, paneId, {
        ...(patch.text !== undefined ? { scrollback: patch.text } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.state !== undefined ? { state: patch.state } : {}) });
      const tabPatch = patch.title !== undefined
        ? { ...next, tabs: next.tabs.map((tab) => tab.id === pane.tabId ? { ...tab, label: patch.title! } : tab) } : next;
      const saveError = persist(tabPatch);
      if (patch.text !== undefined) notifyVirtualOutput(paneId, patch.text);
      return { exitCode: 0, message: saveError ? `not saved yet: ${saveError}` : 'ok' };
    },

    /** Remove a virtual tab (its tab too). A PTY-backed pane is never closed here. */
    closeVirtual(paneId: string): ElsResult {
      const pane = journal.panes.find((row) => row.id === paneId);
      if (!pane || pane.kind !== 'harness-child') return { exitCode: 1, message: `els child: unknown child tab ${paneId}` };
      virtualOutputListeners.delete(paneId);
      deps.onVirtualClosed?.(paneId);
      const saveError = persist({ ...journal, panes: journal.panes.filter((row) => row.id !== paneId),
        tabs: journal.tabs.filter((tab) => tab.id !== pane.tabId) });
      return { exitCode: 0, message: saveError ? `not saved yet: ${saveError}` : 'ok' };
    },

    /** The pane id at `ws/tab/pane` (ids, as in an address), or undefined when no pane has that address. */
    locate(ws: string, tab: string, pane: string): string | undefined {
      const hit = journal.panes.find((row) => row.id === pane && row.tabId === tab);
      const owner = hit ? journal.tabs.find((row) => row.id === tab && row.workspaceId === ws) : undefined;
      return hit && owner ? hit.id : undefined;
    },

    /** Stop every pane PTY (server shutdown). A holder-owned PTY is released, not killed (D1a: the next server
     *  re-attaches to the holder, the pane survives the restart); a PTY in this process still dies. The journal keeps the panes. */
    stopAll(): void {
      for (const paneId of queues.keys()) discardQueue(paneId, 'server shutdown');
      for (const watch of cwdSubscriptions.values()) watch.checkpoint();
      for (const paneId of cwdSubscriptions.keys()) unwatchCwd(paneId);
      procCwdReader.dispose();
      if (journalRetry) clearTimeout(journalRetry);
      journalRetry = undefined;
      const saveError = flushJournal();
      if (saveError) process.stderr.write(`els: shutdown journal not saved: ${saveError}\n`);
      for (const pty of ptys.values()) {
        if (typeof pty.detach === 'function') { try { pty.detach(); } catch { /* already gone */ } }
        else { try { pty.kill(); } catch { /* already gone */ } }
      }
    },
  };
  closePaneRef = (ref: string, reason?: string) => coreApi.close(ref, reason);
  return coreApi;
}

export type ElsCore = ReturnType<typeof createElsCore>;

/** Unread mail badges (미ack 수 + 최장 대기) for the listed seats — one ledger read; absent/locked ledger → none, never throws (ls must not fail on badge lookup). */
function mailBadgesOf(seats: readonly string[]): ReadonlyMap<string, { count: number; oldestCreatedAt: string | null } | null> {
  try { return readUnreadMailBadges(seats); } catch { return new Map(); }
}

// ── HQ-SEAT-REOPEN-LAZY (0.4.3 P2 · HQ-STANDBY-SWITCH §8) ────────────────────

export interface LazySeatDescriptor {
  readonly seatId: string;
  readonly kind: 'coordinator' | 'loop' | 'hand';
  readonly space: string;
  readonly host: string;
  readonly openCostSeconds?: number;
}

export interface LazyReopenPlan {
  readonly immediate: readonly LazySeatDescriptor[];
  readonly deferred: readonly LazySeatDescriptor[];
  readonly eagerEstimatedSeconds: number;
  readonly lazyEstimatedSeconds: number;
}

/**
 * Partition seat tabs during HQ promotion so only coordinators and loop view tabs reopen immediately
 * while unassigned hand tabs are deferred until work assignment — keeping full promotion RTO ≤ 15m.
 */
export function planLazySeatReopen(
  seats: readonly LazySeatDescriptor[],
  opts: { readonly perTabOpenSeconds?: number; readonly assignedHands?: ReadonlySet<string> } = {},
): LazyReopenPlan {
  const defaultCost = opts.perTabOpenSeconds ?? 15; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8 (~60 tabs eager = 15-25m)
  const assignedUpper = new Set([...(opts.assignedHands ?? [])].map((s) => s.trim().toUpperCase()));
  const immediate: LazySeatDescriptor[] = [];
  const deferred: LazySeatDescriptor[] = [];
  let eagerEstimatedSeconds = 0;
  let lazyEstimatedSeconds = 0;

  for (const seat of seats) {
    const cost = seat.openCostSeconds ?? defaultCost;
    eagerEstimatedSeconds += cost;
    const isImmediate = seat.kind !== 'hand' || assignedUpper.has(seat.seatId.trim().toUpperCase());
    if (isImmediate) {
      immediate.push(seat);
      lazyEstimatedSeconds += cost;
    } else {
      deferred.push(seat);
    }
  }
  return { immediate, deferred, eagerEstimatedSeconds, lazyEstimatedSeconds };
}

export interface LazySeatReopenEvent {
  readonly seatId: string;
  readonly kind: 'coordinator' | 'loop' | 'hand';
  readonly space: string;
  readonly phase: 'immediate' | 'on-assign';
  readonly openedAtMs: number;
  readonly openedAtIso: string;
}

export interface LazySeatReopenFailureEvent {
  readonly seatId: string;
  readonly kind: 'coordinator' | 'loop' | 'hand';
  readonly space: string;
  readonly phase: 'immediate' | 'on-assign';
  readonly error: string;
  readonly atMs: number;
  readonly atIso: string;
}

export interface LazySeatAssignmentRecord {
  readonly seatId: string;
  readonly atMs: number;
  readonly atIso: string;
  readonly outcome: 'opened' | 'already-open' | 'not-deferred' | 'failed';
}

export interface LazySeatRestartRecord {
  readonly atMs: number;
  readonly atIso: string;
  readonly preservedOpenedCount: number;
  readonly preservedDeferredCount: number;
}

export interface LazySeatReopenSnapshot {
  readonly startedAtMs: number;
  readonly sessionKey?: string;
  readonly deferred: readonly LazySeatDescriptor[];
  readonly openedIds: readonly string[];
  readonly events: readonly LazySeatReopenEvent[];
  readonly failures: readonly LazySeatReopenFailureEvent[];
  readonly assignments: readonly LazySeatAssignmentRecord[];
  readonly restarts: readonly LazySeatRestartRecord[];
}

export interface LazySeatReopenExecutionRecord {
  readonly startedAtIso: string;
  readonly completedAtIso: string;
  readonly rtoSeconds: number;
  readonly immediateTabs: readonly string[];
  readonly onAssignTabs: readonly string[];
  readonly openedTabs: readonly string[];
  readonly deferredTabs: readonly string[];
  readonly events: readonly LazySeatReopenEvent[];
  readonly failures: readonly LazySeatReopenFailureEvent[];
  readonly assignments: readonly LazySeatAssignmentRecord[];
  readonly restarts: readonly LazySeatRestartRecord[];
}

/** Tracks deferred hand tabs after HQ promotion and opens each hand lazily on its first assignment. */
export class LazySeatReopenRegistry {
  private readonly deferredById = new Map<string, LazySeatDescriptor>();
  private readonly openedIds = new Set<string>();
  private readonly requeuedIds = new Set<string>();
  private readonly openedDeltaIds = new Set<string>();
  private readonly events: LazySeatReopenEvent[] = [];
  private readonly failures: LazySeatReopenFailureEvent[] = [];
  private readonly assignments: LazySeatAssignmentRecord[] = [];
  private readonly restarts: LazySeatRestartRecord[] = [];
  private readonly inFlightOpens = new Map<string, Promise<unknown>>();
  private readonly now: () => number;
  private startedAtMs: number;
  private sessionKey?: string;

  constructor(opts: { readonly now?: () => number; readonly startedAtMs?: number; readonly sessionKey?: string } = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.startedAtMs = opts.startedAtMs ?? this.now();
    this.sessionKey = opts.sessionKey;
  }

  /** Capture durable registry state for post-promotion restart recovery. */
  snapshot(): LazySeatReopenSnapshot {
    return {
      startedAtMs: this.startedAtMs,
      ...(this.sessionKey ? { sessionKey: this.sessionKey } : {}),
      deferred: [...this.deferredById.values()],
      openedIds: [...this.openedIds],
      events: [...this.events],
      failures: [...this.failures],
      assignments: [...this.assignments],
      restarts: [...this.restarts],
    };
  }

  /** Rehydrate registry after process restart and record preserved counts in executionRecord(). */
  static restore(
    snapshot: LazySeatReopenSnapshot,
    opts: { readonly now?: () => number; readonly recordRestart?: boolean; readonly sessionKey?: string } = {},
  ): LazySeatReopenRegistry {
    const effectiveKey = opts.sessionKey ?? snapshot.sessionKey;
    const reg = new LazySeatReopenRegistry({
      now: opts.now,
      startedAtMs: snapshot.startedAtMs,
      ...(effectiveKey ? { sessionKey: effectiveKey } : {}),
    });
    for (const id of snapshot.openedIds) reg.openedIds.add(id.trim().toUpperCase());
    for (const d of snapshot.deferred) {
      const key = d.seatId.trim().toUpperCase();
      if (!reg.openedIds.has(key)) reg.deferredById.set(key, d);
    }
    reg.events.push(...snapshot.events);
    reg.failures.push(...snapshot.failures);
    reg.assignments.push(...snapshot.assignments);
    reg.restarts.push(...snapshot.restarts);
    const shouldRecordRestart = opts.recordRestart !== undefined
      ? opts.recordRestart
      : (opts.sessionKey !== undefined ? (snapshot.sessionKey !== undefined && snapshot.sessionKey !== opts.sessionKey) : true);
    if (shouldRecordRestart) {
      const ts = reg.now();
      reg.restarts.push({
        atMs: ts,
        atIso: new Date(ts).toISOString(),
        preservedOpenedCount: reg.openedIds.size,
        preservedDeferredCount: reg.deferredById.size,
      });
    }
    return reg;
  }

  /** Return a previously opened seat whose live pane exited back to deferred state for safe reopen. */
  requeueExited(seat: LazySeatDescriptor): void {
    const key = seat.seatId.trim().toUpperCase();
    this.openedIds.delete(key);
    this.openedDeltaIds.delete(key);
    this.requeuedIds.add(key);
    this.deferredById.set(key, seat);
  }

  requeuedSet(): ReadonlySet<string> {
    return this.requeuedIds;
  }

  openedDeltaSet(): ReadonlySet<string> {
    return this.openedDeltaIds;
  }

  clearCommitDeltas(): void {
    this.requeuedIds.clear();
    this.openedDeltaIds.clear();
  }

  registerDeferred(seats: readonly LazySeatDescriptor[]): void {
    for (const s of seats) {
      const key = s.seatId.trim().toUpperCase();
      if (!this.openedIds.has(key)) this.deferredById.set(key, s);
    }
  }

  recordImmediateOpened(seat: LazySeatDescriptor): void {
    const key = seat.seatId.trim().toUpperCase();
    this.deferredById.delete(key);
    this.requeuedIds.delete(key);
    this.openedDeltaIds.add(key);
    if (this.openedIds.has(key)) return;
    this.openedIds.add(key);
    const ts = this.now();
    this.events.push({
      seatId: seat.seatId,
      kind: seat.kind,
      space: seat.space,
      phase: 'immediate',
      openedAtMs: ts,
      openedAtIso: new Date(ts).toISOString(),
    });
  }

  recordFailed(seat: LazySeatDescriptor, phase: 'immediate' | 'on-assign', error: unknown): void {
    const ts = this.now();
    this.failures.push({
      seatId: seat.seatId,
      kind: seat.kind,
      space: seat.space,
      phase,
      error: error instanceof Error ? error.message : String(error),
      atMs: ts,
      atIso: new Date(ts).toISOString(),
    });
  }

  markOpened(seatId: string): void {
    const key = seatId.trim().toUpperCase();
    this.deferredById.delete(key);
    this.requeuedIds.delete(key);
    this.openedDeltaIds.add(key);
    this.openedIds.add(key);
  }

  isDeferred(seatId: string): boolean {
    return this.deferredById.has(seatId.trim().toUpperCase());
  }

  isOpened(seatId: string): boolean {
    return this.openedIds.has(seatId.trim().toUpperCase());
  }

  pendingCount(): number {
    return this.deferredById.size;
  }

  hasInFlightOpen(seatId: string): boolean {
    return this.inFlightOpens.has(seatId.trim().toUpperCase());
  }

  executionRecord(startedAtMs = this.startedAtMs, completedAtMs = this.now()): LazySeatReopenExecutionRecord {
    const immediateTabs = this.events.filter((e) => e.phase === 'immediate').map((e) => e.seatId);
    const onAssignTabs = this.events.filter((e) => e.phase === 'on-assign').map((e) => e.seatId);
    const deferredTabs = [...this.deferredById.values()].map((s) => s.seatId);
    return {
      startedAtIso: new Date(startedAtMs).toISOString(),
      completedAtIso: new Date(completedAtMs).toISOString(),
      rtoSeconds: Math.max(0, Math.round((completedAtMs - startedAtMs) / 1_000)),
      immediateTabs,
      onAssignTabs,
      openedTabs: [...immediateTabs, ...onAssignTabs],
      deferredTabs,
      events: [...this.events],
      failures: [...this.failures],
      assignments: [...this.assignments],
      restarts: [...this.restarts],
    };
  }

  async ensureOpenOnAssign<T>(
    seatId: string,
    openSeat: (seat: LazySeatDescriptor) => Promise<T> | T,
  ): Promise<{ readonly opened: boolean; readonly alreadyOpen: boolean; readonly result?: T }> {
    const key = seatId.trim().toUpperCase();
    const recordAssign = (id: string, outcome: LazySeatAssignmentRecord['outcome']): void => {
      const ts = this.now();
      this.assignments.push({ seatId: id, atMs: ts, atIso: new Date(ts).toISOString(), outcome });
    };

    if (this.openedIds.has(key)) {
      recordAssign(seatId, 'already-open');
      return { opened: false, alreadyOpen: true };
    }
    const existingFlight = this.inFlightOpens.get(key);
    if (existingFlight) {
      try {
        await existingFlight;
      } catch (error) {
        recordAssign(seatId, 'failed');
        throw error;
      }
      if (this.openedIds.has(key)) {
        recordAssign(seatId, 'already-open');
        return { opened: false, alreadyOpen: true };
      }
      recordAssign(seatId, 'failed');
      return { opened: false, alreadyOpen: false };
    }
    const descriptor = this.deferredById.get(key);
    if (!descriptor) {
      recordAssign(seatId, 'not-deferred');
      return { opened: false, alreadyOpen: false };
    }

    const work = Promise.resolve().then(() => openSeat(descriptor));
    this.inFlightOpens.set(key, work);
    try {
      const result = await work;
      this.deferredById.delete(key);
      this.requeuedIds.delete(key);
      this.openedDeltaIds.add(key);
      if (this.openedIds.has(key)) {
        recordAssign(descriptor.seatId, 'already-open');
        return { opened: false, alreadyOpen: true, result };
      }
      this.openedIds.add(key);
      const ts = this.now();
      this.events.push({
        seatId: descriptor.seatId,
        kind: descriptor.kind,
        space: descriptor.space,
        phase: 'on-assign',
        openedAtMs: ts,
        openedAtIso: new Date(ts).toISOString(),
      });
      recordAssign(descriptor.seatId, 'opened');
      return { opened: true, alreadyOpen: false, result };
    } catch (error) {
      this.recordFailed(descriptor, 'on-assign', error);
      recordAssign(descriptor.seatId, 'failed');
      throw error;
    } finally {
      this.inFlightOpens.delete(key);
    }
  }
}

/** Durable lazy-seat-reopen registry file under `<stateRoot>/federation/`. */
export const lazyReopenStatePath = (stateRoot: string): string => join(stateRoot, 'federation', 'lazy-reopen.json');

/** Read & validate a persisted `LazySeatReopenSnapshot` from disk (null = absent or invalid). */
export function readLazySeatReopenSnapshot(filePath: string): LazySeatReopenSnapshot | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<LazySeatReopenSnapshot>;
    if (
      typeof parsed.startedAtMs !== 'number'
      || !Array.isArray(parsed.deferred)
      || !Array.isArray(parsed.openedIds)
      || !Array.isArray(parsed.events)
      || !Array.isArray(parsed.failures)
      || !Array.isArray(parsed.assignments)
      || !Array.isArray(parsed.restarts)
    ) {
      return null;
    }
    return parsed as LazySeatReopenSnapshot;
  } catch {
    return null;
  }
}

/** Rehydrate a persisted `LazySeatReopenRegistry` snapshot from disk (null = absent or invalid). */
export function loadLazySeatReopenRegistry(
  filePath: string,
  opts: { readonly now?: () => number; readonly recordRestart?: boolean; readonly sessionKey?: string } = {},
): LazySeatReopenRegistry | null {
  const snap = readLazySeatReopenSnapshot(filePath);
  return snap ? LazySeatReopenRegistry.restore(snap, opts) : null;
}

function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException)?.code === 'EPERM'; }
}

/** Cross-process POSIX mkdir lock with dead-PID reclaim and token-checked unlock; never steals a live owner's lock. */
export async function withLazyDirLock<T>(
  lockDir: string,
  fn: () => Promise<T> | T,
  opts: { readonly waitMs?: number } = {},
): Promise<T> {
  mkdirSync(dirname(lockDir), { recursive: true });
  const deadline = Date.now() + (opts.waitMs ?? 15_000);
  const ownerFile = join(lockDir, 'owner.json');
  const token = randomBytes(8).toString('hex');
  let acquired = false;
  while (!acquired) {
    try {
      mkdirSync(lockDir);
      writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, token, atMs: Date.now() }), 'utf8');
      acquired = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw error;
      let reclaim = false;
      try {
        const owner = JSON.parse(readFileSync(ownerFile, 'utf8')) as { pid?: unknown };
        if (typeof owner.pid === 'number' && !isPidAlive(owner.pid)) reclaim = true;
      } catch {
        // Owner file absent briefly after mkdirSync; only reclaim if lock dir looks orphaned (>1s without owner.json).
        try {
          if (Date.now() - statSync(lockDir).mtimeMs > 1_000) reclaim = true;
        } catch {
          reclaim = false;
        }
      }
      if (reclaim) {
        try { rmSync(lockDir, { recursive: true, force: true }); } catch { /* raced another waiter */ }
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`lazy reopen lock timed out: ${lockDir}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      const owner = JSON.parse(readFileSync(ownerFile, 'utf8')) as { token?: unknown };
      if (owner.token === token) rmSync(lockDir, { recursive: true, force: true });
    } catch { /* never unlink a lock whose token does not match ours */ }
  }
}

/** Write a snapshot atomically; callers propagate any disk error rather than masking it. */
function writeLazySnapshotAtomic(filePath: string, snapshot: LazySeatReopenSnapshot): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  renameSync(temp, filePath);
}

export interface LazyCommittedCounts {
  readonly events: number;
  readonly failures: number;
  readonly assignments: number;
  readonly restarts: number;
}

/** Merge newly appended slices onto the latest on-disk snapshot under a cross-process lock. */
export async function commitLazySeatReopenDelta(
  filePath: string,
  baseCounts: LazyCommittedCounts,
  registry: LazySeatReopenRegistry,
): Promise<{ readonly merged: LazySeatReopenSnapshot; readonly committedCounts: LazyCommittedCounts }> {
  return await withLazyDirLock(`${filePath}.write.lock`, () => {
    const current = registry.snapshot();
    const committedCounts: LazyCommittedCounts = {
      events: current.events.length,
      failures: current.failures.length,
      assignments: current.assignments.length,
      restarts: current.restarts.length,
    };
    const requeued = registry.requeuedSet();
    const openedDelta = registry.openedDeltaSet();
    const disk = readLazySeatReopenSnapshot(filePath);
    if (!disk) {
      writeLazySnapshotAtomic(filePath, current);
      registry.clearCommitDeltas();
      return { merged: current, committedCounts };
    }
    const mergedOpened = [
      ...new Set([
        ...disk.openedIds
          .map((id) => id.trim().toUpperCase())
          .filter((id) => !requeued.has(id)),
        ...openedDelta,
      ]),
    ];
    const openedSet = new Set(mergedOpened);
    const mergedDeferredMap = new Map<string, LazySeatDescriptor>();
    for (const d of disk.deferred) {
      const k = d.seatId.trim().toUpperCase();
      if (!openedSet.has(k)) mergedDeferredMap.set(k, d);
    }
    for (const d of current.deferred) {
      const k = d.seatId.trim().toUpperCase();
      if (!openedSet.has(k)) mergedDeferredMap.set(k, d);
    }
    const merged: LazySeatReopenSnapshot = {
      startedAtMs: Math.min(disk.startedAtMs, current.startedAtMs),
      ...(current.sessionKey ? { sessionKey: current.sessionKey } : disk.sessionKey ? { sessionKey: disk.sessionKey } : {}),
      deferred: [...mergedDeferredMap.values()],
      openedIds: mergedOpened,
      events: [...disk.events, ...current.events.slice(baseCounts.events)],
      failures: [...disk.failures, ...current.failures.slice(baseCounts.failures)],
      assignments: [...disk.assignments, ...current.assignments.slice(baseCounts.assignments)],
      restarts: [...disk.restarts, ...current.restarts.slice(baseCounts.restarts)],
    };
    writeLazySnapshotAtomic(filePath, merged);
    registry.clearCommitDeltas();
    return { merged, committedCounts };
  });
}
