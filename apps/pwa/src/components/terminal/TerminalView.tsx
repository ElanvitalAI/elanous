'use client';

// WT-S-1 — terminal view wired to a daemon-side
// PreviewTerminal via the ACP `agent_thought_chunk` channel + the
// `elanous/term/*` envelope. Input writeback / mouse / spawn arrive in
// later slices (WT-A).
//
// DESKTOP-SHELL-1 scene 7 — the screen is the libghostty-vt WASM core drawn on a Canvas
// (./ghostty/terminal · the same core the desktop shell uses); xterm.js is gone.
//
// The component owns the terminal lifecycle and one ACP
// connection per (sessionId, terminalId) pair. The ACP connection
// auto-handshakes on open via DaemonClient.connectAcp() — see
// daemon-client.ts AcpConnectionImpl.
//
// Wire shape (incoming):
//   { method: 'session/update', params: { sessionId, update: {
//       sessionUpdate: 'agent_thought_chunk',
//       content: { type: 'text', text: '<ElanousTermEnvelope>' } } } }

import { preloadTerminalFont } from '@/lib/terminal-font';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DaemonClient, DaemonTerminalSummary } from '@/lib/daemon-client';
import { ptySnapshotOutcome, ptySnapshotReplacement } from './pty-snapshot';
import { cellFromPoint, isMouseModeOff, mouseButtonName } from './pty-mouse-forward';
import { applyTuiFrameEnvelope, emptyTuiObserveState, listObserveSurfaces, pruneStaleSurfaces, type TuiObserveState } from '@/lib/tui-observe';
// We intentionally exclude `sessionId` from the effect deps so the
// auto-handshake socket isn't torn down when the daemon-issued
// sessionId propagates back into DaemonProvider — that propagation is
// the *result* of this connection, not a trigger to reconnect.
import { GhosttyTerminal } from '@/components/terminal/ghostty/terminal';

import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { parseElanousTermEnvelope } from '@/lib/elanous-term-envelope';
import { getPeerId } from '@/lib/peer-id';
import { connectWords } from '@/lib/device-connect';
import { classifyAcpFailure, reconnectDelayMs } from './acp-failure';
import { TerminalMenu } from './TerminalMenu';
import { dispatchTouchWheel, touchScrollAction, touchScrollLines, touchWheelLines } from './touch-scroll';
import { createPaneTouches, createPinchZoom } from './pinch-zoom';
import { createXtermResizeController } from '@/lib/xterm-resize-controller';
import { createSettledGrid } from './terminal-grid';
import { isXtermCapabilityResponse } from '@/lib/xterm-capability-filter';
import { createTerminalInputSender } from './terminal-input-sender';
import { newShellLine, TerminalCatchUp } from './terminal-catch-up';
import { useWords } from '@/lib/screen-words';
import { TERMINAL_PANES_CHANGED_EVENT } from '@/lib/terminal-pane-tree';
import { registerTerminalHistoryView, registerTerminalInput, takeStickyModifiers } from './terminal-input-registry';
import { applyStickyModifiers, canApplyStickyModifiers } from '@/lib/key-sequences';
import { shouldClear } from './terminal-clear';
import { TERMINAL_BIG_EVENT, TERMINAL_VIEW_EVENT, clampFontSize, fontStepKey, isFocusToggleKey, isPhoneScreen, publishTermFontSize, readTermFocusStartDisabled, readTermFontSize, subscribeTermFontSize, writeTermFocusStartDisabled, writeTermFontSize } from '@/lib/term-focus';
import { useCompactMode } from '@/lib/compact-mode';
import { uploadAttachment } from '@/lib/upload-attachment';
import { sendToTerminal } from './terminal-input-registry';
import { createTerminalPictureIntake, readPaste, type PictureLineVars } from './terminal-picture';
import { createPictureRoad } from './terminal-picture-road';
import { takeKeysWhenSeen } from './terminal-keys';

/** Terminal control bytes must use the key route so shells receive them as input, not as split UI text. */
export function isTerminalKeyInput(data: string): boolean {
  return data.startsWith('\x1b') || data === '\r' || data === '\n' || data === '\x7f' || data === '\t' || data === '\x03' || data === '\x04';
}

interface Props {
  sessionId: string;
  terminalId: string;
  /** DESKTOP-PANE-SPLIT — the folder a NEW shell starts in (a split shell opens where the clicked pane is). Ignored on attach. */
  cwd?: string;
  /** DESKTOP-TERM-SPLIT — typed into a NEW shell once it is ready (e.g. `codex\r`): the pane's chosen agent. Never on attach. */
  startLine?: string;
  /** Only show a shell that is there. When it is gone nothing starts: its last text stands here with «Open again». */
  joinOnly?: boolean;
  onOpenAgain?: () => void;
  /** One-shot focus request from an explicit launcher selection. */
  takeInitialFocus?: () => boolean;
  /** Goes up each time the terminals come to the front: a shell that already stands here asks `takeInitialFocus` again. */
  keyTurn?: number;
  clearRequest?: number;
  /** A header stands above this terminal and holds its controls, so no row of its own is drawn. `top`: that much of the window's first line stays
   *  when the terminal fills the window. `app`: the desktop app; its window is not made full screen, there Escape would leave it and never reach the program. */
  header?: { readonly top: number; readonly app: boolean };
  sharedFontSize?: number | null;
  onFontSizeChange?: (size: number) => void;
  /** Default false at WT-A-2a — keyboard input flows back to PTY via
   *  ACP `terminal/input`. Pass `readOnly={true}` for view-only modes
   *  (e.g. multi-device viewer that shouldn't compete on stdin). */
  readOnly?: boolean;
  /** WT-M-1 — fires when another peer (peerId !== ours) sends input
   *  to this terminal. Caller can debounce + flash a small badge.
   *  `bytes` is a coarse intensity hint. */
  onForeignInputActivity?: (info: { peerId: string; bytes: number; timestamp: number }) => void;
}

/** 새 셸의 «첫 출력»을 기다리는 입력 관문의 상한(ms). */
export const SHELL_READY_CAP_MS = 2_000;
/** How long the line about a pasted picture stays. It lies over the screen: a row of its own would resize the program under it. */
const PICTURE_LINE_MS = 8_000;
/** The daemon reads one `ps` for the answer (2 s at most). */
const ELSEWHERE_ANSWER_MS = 2_500;

export type TerminalViewProps =
  | ({ mode: 'own' } & Props)
  | ({ mode: 'attach' } & AttachProps)
  | ({ mode: 'mirror' } & MirrorProps);

/** Keys typed while the line is away wait this long for the same shell (a phone or tablet coming back needs 1-5 s). */
const HELD_KEYS_MAX_MS = 10_000;
/** A line or two of typing; a paste into a lost line is reported instead. */
const HELD_KEYS_MAX_CHARS = 512;

export function TerminalView(props: TerminalViewProps) {
  switch (props.mode) {
    case 'own': return <XtermView {...props} />;
    case 'attach': return <PtyLiveView {...props} />;
    case 'mirror': return <TuiMirrorView {...props} />;
  }
}

export function XtermView({ sessionId, terminalId, cwd, startLine, joinOnly = false, onOpenAgain, takeInitialFocus, keyTurn = 0, clearRequest = 0, readOnly = false, onForeignInputActivity, sharedFontSize, onFontSizeChange, header }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const termRef = useRef<GhosttyTerminal | null>(null);
  const setFontSizeRef = useRef<(size: number) => void>(() => {});
  const applySharedFontSizeRef = useRef<(size: number) => void>(() => {});
  const cancelPinchForFontChangeRef = useRef<(size: number) => void>(() => {});
  const onFontSizeChangeRef = useRef(onFontSizeChange);
  onFontSizeChangeRef.current = onFontSizeChange;
  const sharedFontSizeRef = useRef(sharedFontSize);
  sharedFontSizeRef.current = sharedFontSize;
  const lastFontSizeRef = useRef<number | null>(null);
  const controlledFontSize = sharedFontSize != null && onFontSizeChange != null;
  // TERM2 집중 모드 — 터미널 표면이 화면 전체를 덮는다(사이드바·머리 줄·독·칩을 하나씩 숨기지 않는다).
  const hostRef = useRef<HTMLDivElement>(null);
  const takeKeysRef = useRef(takeInitialFocus);
  takeKeysRef.current = takeInitialFocus;
  // A shell that is still opening asks by itself once it stands (below), so the turn is not used up here.
  useEffect(() => {
    if (keyTurn <= 0 || readOnly || !termRef.current) return;
    return takeKeysWhenSeen(hostRef.current, () => { if (takeKeysRef.current?.()) termRef.current?.focus(); });
  }, [keyTurn, readOnly]);
  const { compact } = useCompactMode();
  // On a phone the header is not in sight: the terminal keeps its own controls.
  const headed = compact ? undefined : header;
  const inApp = headed?.app === true;
  const [focusMode, setFocusMode] = useState(false);
  const focusModeRef = useRef(focusMode);
  focusModeRef.current = focusMode;
  const initialFocusChecked = useRef(false);
  useEffect(() => {
    if (initialFocusChecked.current || !compact) return;
    initialFocusChecked.current = true;
    if (window.matchMedia?.('(pointer: coarse)').matches && isPhoneScreen(window.screen)) {
      let storage: Storage | null = null;
      try { storage = window.localStorage; } catch { /* Default to focus mode when storage is unavailable. */ }
      if (!readTermFocusStartDisabled(storage)) { focusModeRef.current = true; setFocusMode(true); }
    }
  }, [compact]);
  const toggleFocusMode = () => {
    const wasFocused = focusModeRef.current;
    focusModeRef.current = !wasFocused;
    if (wasFocused) {
      try { writeTermFocusStartDisabled(window.localStorage); } catch { /* The exit still applies. */ }
    }
    setFocusMode(!wasFocused);
  };
  const previousClearRequestRef = useRef<number | undefined>(undefined);
  const clearTerminalIdRef = useRef(terminalId);
  if (clearTerminalIdRef.current !== terminalId) {
    clearTerminalIdRef.current = terminalId;
    previousClearRequestRef.current = undefined;
  }
  // The ACP handshake, not the shared provider prop, owns this view's session.
  // Other consumers can update the provider with a different connection's id.
  const sessionIdRef = useRef(sessionId);

  // WT-M-1 — keep the latest callback in a ref so the effect closure
  // doesn't go stale when the parent re-creates the function. The
  // effect intentionally excludes this from deps (re-running it would
  // tear down + re-spawn the PTY, which is not what changing a UI
  // callback should do).
  const onForeignInputActivityRef = useRef(onForeignInputActivity);
  onForeignInputActivityRef.current = onForeignInputActivity;

  const { client, config, setSessionId } = useDaemon();
  const [pictureLine, setPictureLine] = useState<{ text: string; vars?: PictureLineVars }>({ text: '' });
  const pictureStatus = pictureLine.text;
  const setPictureStatus = (text: string, vars?: PictureLineVars) => setPictureLine({ text, ...(vars ? { vars } : {}) });
  const [shownTerm, setShownTerm] = useState<GhosttyTerminal | null>(null);
  const pictureRoadRef = useRef<ReturnType<typeof createPictureRoad> | null>(null);
  const pictureWritableRef = useRef(false);
  const pictureTerminalRef = useRef(terminalId);
  pictureTerminalRef.current = terminalId;
  const worksElsewhereRef = useRef<() => Promise<boolean>>(async () => false);
  useEffect(() => {
    if (!pictureLine.text || pictureLine.text.includes('…')) return; // still on its way
    const timer = setTimeout(() => setPictureLine({ text: '' }), PICTURE_LINE_MS);   // wait-reason: a notice stays 8 s, long enough to read, then the terminal is free again
    return () => clearTimeout(timer);
  }, [pictureLine]);
  const [acpStatus, setAcpStatus] = useState<{
    state: 'CONNECTING' | 'OPEN' | 'FAILED' | 'CLOSED';
    terminalId: string;
    connectingSince: number;
    /** 닫힘·실패 사유(서버 close reason 포함). */
    reason?: string;
  }>(() => ({ state: 'CONNECTING', terminalId, connectingSince: Date.now() }));
  // 끊기면 다시 붙는다 — 데몬 재시작 뒤 FAILED/CLOSED 에 멈춰 있던 것(대표 2026-09-28). 값이 바뀌면 연결을 새로 연다.
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const reconnectAttemptRef = useRef(0);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  /** Keys typed while the line was away, in memory only. They go to the same shell when it is back in time; for a new shell,
   *  or when it took longer, they are reported and not sent: an Enter must not run something long after it was typed. */
  const heldKeysRef = useRef<{ terminalId: string; text: string; chunks: string[]; since: number } | null>(null);
  const comeBackNowRef = useRef<() => void>(() => {});
  // TERMINAL-KEEPS-ITS-SCREEN — the screen outlives the connection: a lost line used to throw it away at every retry.
  const screenRef = useRef<{ term: GhosttyTerminal; catchUp: TerminalCatchUp; attached: boolean } | null>(null);
  const t = useWords();
  const wordsRef = useRef(t);
  wordsRef.current = t;
  const [goneIn, setGoneIn] = useState<string | null>(null);
  const goneRef = useRef(false);
  const [newShellIn, setNewShellIn] = useState<string | null>(null);
  /** A Windows computer without Git, and an AI starts in this terminal: a plain shell needs no word about it. */
  const [gitMissingIn, setGitMissingIn] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [inputError, setInputError] = useState<{ terminalId: string; dropped: number; newShell: boolean } | null>(null);
  const visibleInputError = inputError?.terminalId === terminalId ? inputError : null;
  const acpState = acpStatus.terminalId === terminalId ? acpStatus.state : 'CONNECTING';
  pictureWritableRef.current = !readOnly && acpState === 'OPEN';
  useEffect(() => () => { pictureWritableRef.current = false; }, [terminalId]);
  const pictureIntake = createTerminalPictureIntake({
    canType: () => pictureWritableRef.current && pictureTerminalRef.current === terminalId,
    upload: async (file) => {
      const result = await uploadAttachment({ baseUrl: config.baseUrl, token: config.token, file, from: 'terminal' });
      if (!result.ok) throw new Error(result.reason);
      if (!result.meta.path) throw new Error('Missing attachment path');
      return result.meta.path;
    },
    type: (data) => { if (!sendToTerminal(terminalId, data)) throw new Error('Terminal is not connected'); },
    status: setPictureStatus,
    elsewhere: () => worksElsewhereRef.current(),
    road: {
      open: () => pictureRoadRef.current?.open() ?? false,
      send: async (file, progress) => pictureRoadRef.current?.send(file, progress) ?? { ok: false, why: 'no-answer' },
    },
  });
  const connectingSince = acpStatus.terminalId === terminalId ? acpStatus.connectingSince : now;

  useEffect(() => {
    if (acpState !== 'CONNECTING') return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [acpState, terminalId]);

  useEffect(() => {
    if (!ref.current) return;
    preloadTerminalFont();
    const before = screenRef.current;
    const term = before?.term ?? new GhosttyTerminal({
      // Bundled via apps/pwa/public/fonts/ + @font-face in globals.css.
      // Falls back to system JetBrains Mono / monospace if bundle is
      // mid-loading — `font-display: swap` makes the swap-in seamless.
      fontFamily: '"JetBrainsMono Nerd Font", "JetBrains Mono", monospace',
      fontSize: (sharedFontSizeRef.current != null && onFontSizeChangeRef.current
        ? sharedFontSizeRef.current
        : lastFontSizeRef.current ?? sharedFontSizeRef.current) ?? readTermFontSize(
        (() => { try { return window.localStorage; } catch { return null; } })(),
        window.matchMedia?.('(pointer: coarse)').matches ?? false,
      ),
      theme: {
        background: '#0d0c08',
        foreground: '#e9e3d4',
        cursor: '#e9e3d4',
      },
      scrollback: 5000,
      cursorBlink: !readOnly,
      disableStdin: readOnly,
    });
    const catchUp = before?.catchUp ?? new TerminalCatchUp((data) => { pictureRoadRef.current?.seen(data); term.write(data); });
    const screen = { term, catchUp, attached: before?.attached ?? false };
    screenRef.current = screen;
    /** This view showed a shell before its line was lost. */
    const comesBack = screen.attached;
    catchUp.connecting();
    if (!before) {
      debugLog('webterm.xterm.boot', { sessionId, terminalId, readOnly });
      term.open(ref.current);
    }
    termRef.current = term;
    setShownTerm(term);
    const stopKeys = before || readOnly ? undefined : takeKeysWhenSeen(hostRef.current, () => { if (takeKeysRef.current?.()) termRef.current?.focus(); });
    // Read-only CDP scenario hook: inspect the rendered xterm buffer, not daemon replay or DOM canvas text.
    const screenHost = hostRef.current as (HTMLDivElement & { __elanousTerm?: GhosttyTerminal }) | null;
    if (screenHost) screenHost.__elanousTerm = term;
    // TERMINAL-KEEPS-ITS-TEXT — the grid follows its place only when that is seen and has stopped moving (terminal-grid.ts).
    /** The size the shell has, as far as this view knows. null = it was not asked yet. */
    let shellGrid: { cols: number; rows: number } | null = null;
    const tellShellTheSize = () => {
      if (readOnly || !shellGrid || !sessionIdRef.current || !grid.fitted) return;
      const { cols, rows } = term;
      if (shellGrid.cols === cols && shellGrid.rows === rows) return;
      shellGrid = { cols, rows };
      debugLog('webterm.xterm.size-sync', { terminalId, cols, rows });
      void acp.send('terminal/resize', { sessionId: sessionIdRef.current, terminalId, cols, rows })
        .catch((e) => debugLog('webterm.resize.send-error', { reason: String(e) }));
    };
    const grid = createSettledGrid(ref.current, () => {
      try { term.fit(); } catch { /* dimensions not ready yet */ }
    }, tellShellTheSize, comesBack);
    const applyFontSize = (size: number) => {
      const next = clampFontSize(size);
      lastFontSizeRef.current = next;
      if (term.options.fontSize === next) return;
      cancelPinchForFontChangeRef.current(next);
      term.options.fontSize = next;
      try { writeTermFontSize(window.localStorage, next); } catch { /* storage may be blocked */ }
      try { term.fit(); } catch { /* dimensions not ready yet */ }
      debugLog('webterm.focus-mode', { event: 'font', size: next });
    };
    applySharedFontSizeRef.current = applyFontSize;
    const requestFontSize = (size: number) => {
      const next = clampFontSize(size);
      if (term.options.fontSize === next) return;
      const onChange = onFontSizeChangeRef.current;
      if (sharedFontSizeRef.current != null && onChange) {
        // A controlled value is only a request until the parent supplies it.
        onChange(next);
        return;
      }
      applyFontSize(next);
      publishTermFontSize(next);
      // The panel passes the publisher itself while its controlled value initializes.
      if (onChange !== publishTermFontSize) onChange?.(next);
    };
    setFontSizeRef.current = requestFontSize;

    // The screen on the first attach comes from the daemon's viewport below; later ones add what was missed. The old
    // browser-side scrollback copy (xterm SerializeAddon → localStorage) is gone with xterm.

    // WT-S-1.5 — connectAcp() now auto-handshakes (initialize +
    // session/new). The daemon-issued sessionId comes back via the
    // onSession callback; we sync it into DaemonProvider so chat /
    // intake / control surfaces share the same session.
    let confirmInputSession: (sid: string) => void = () => {};
    let sessionAnnounced = false;
    const acp = client.connectAcp({
      ...(sessionId ? { sessionId } : {}),
      onSession: (sid) => {
        if (sid) {
          sessionAnnounced = true;
          sessionIdRef.current = sid;
          confirmInputSession(sid);
        }
        if (sid && sid !== sessionId) {
          debugLog('webterm.acp.session.adopted', { from: sessionId, to: sid });
          setSessionId(sid);
        }
      },
    });
    debugLog('webterm.acp.session.attach', { sessionId, terminalId });
    const road = createPictureRoad(async (data) => {
      const answer = await acp.send('terminal/input', { sessionId: sessionIdRef.current, terminalId, data, peerId: getPeerId() });
      if ((answer as { delivered?: unknown } | null)?.delivered === false) throw new Error('not delivered');
    });
    pictureRoadRef.current = road;
    // An older daemon does not know the question, and a silent one must not hold the picture back: then it goes as it always did.
    worksElsewhereRef.current = () => Promise.race([
      acp.send('terminal/elsewhere', { sessionId: sessionIdRef.current, terminalId }).then((r) => (r as { elsewhere?: unknown } | null)?.elsewhere === true, () => false),
      new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), ELSEWHERE_ANSWER_MS); }),   // wait-reason: a person waits for the paste; no answer in 2.5 s counts as unknown
    ]);
    let lineLost = false; // may be told at once, before the sender below exists
    let keysWaitForNextLine: () => void = () => {};
    const offState = acp.onState((state, error) => {
      const observedAt = Date.now();
      setAcpStatus((current) => ({
        state,
        terminalId,
        connectingSince: state === 'CONNECTING' ? observedAt : current.connectingSince,
        ...(error?.message ? { reason: error.message } : {}),
      }));
      if (state === 'OPEN') reconnectAttemptRef.current = 0;
      // Another try follows, but not on a refused token: there the keys are reported as before.
      if (state === 'CLOSED' || state === 'FAILED') road.lost();
      if ((state === 'CLOSED' || state === 'FAILED') && classifyAcpFailure(error?.message) !== 'auth') { lineLost = true; keysWaitForNextLine(); }
      if (state === 'CONNECTING') setNow(observedAt);
      debugLog('webterm.xterm.acp-state', { terminalId, state, reason: error?.message });
    });

    // WT-A-1b — auto-spawn on first mount. Without this, PWA-only
    // dogfood (no dashboard TUI in the daemon process) has no
    // PreviewTerminal instance to attach to and the screen stays blank.
    // Idempotent on the daemon side: re-mount returns `status:'attached'`.
    // 셸 준비 관문 — 입력은 이게 열릴 때까지 모인다(terminal-input-sender `shellReady`).
    //   붙은(attached) 셸은 바로 · 새로 뜬(spawned) 셸은 첫 출력(프롬프트)에서 · 그래도 20초면 연다 · 실패면 연다(오류 표시는 기존대로).
    let openShell: (via: string) => void = () => {};
    let waitingFirstOutput = false;
    // DESKTOP-TERM-SPLIT — the start line goes through the input sender (queued until the shell is ready).
    let pushStartLine: ((data: string) => void) | null = null;
    const shellWaitStart = Date.now();
    const shellReady = new Promise<void>((resolve) => {
      let opened = false;
      openShell = (via) => { if (opened) return; opened = true; debugLog('webterm.shell.ready', { terminalId, via, ms: Date.now() - shellWaitStart }); resolve(); };
    });
    // TERM4 — 상한 20초 → 2초(대표 10-02 11:5x 폴드8 «바로 안 뜨고 키가 안 먹는다»). 운영 실측: 새 터미널의 관문이
    //   매번 `cap-20s`(20.0~20.6초)로만 열렸다 — 프롬프트가 붙기 «전»에 이미 찍혀 «첫 출력»이 다시 오지 않는다.
    //   셸은 프롬프트 전 입력도 버퍼에 받으므로 짧게 열어도 글자를 잃지 않는다.
    // After a lost line the keys wait for the answer without a cap: only then is it known whether their shell still lives.
    let shellCap: ReturnType<typeof setTimeout> | undefined;
    const capShellWait = () => { shellCap = setTimeout(() => openShell(`cap-${SHELL_READY_CAP_MS}ms`), SHELL_READY_CAP_MS); };
    if (!comesBack) capShellWait();
    let discardWaitingKeys: (reason: string) => void = () => {};
    /** When the first of the keys that came over from the lost line was typed. */
    let heldSince: number | null = null;
    /** The next connection has the screen now: a late answer to this one must not write on it. */
    let replaced = false;
    // Bound each unanswered RPC and retire it before asking again. Only the first one stays open: it started the shell, so
    // its late «spawned» is what sends the start line; every later one hears «attached». One answer ends them all, and
    // closing the view cancels them and the next appointment.
    let spawnTimer: ReturnType<typeof setTimeout> | undefined;
    const spawnAborts = new Set<AbortController>();
    const spawnWithRetry = (params: Record<string, unknown>): Promise<unknown> => new Promise((resolve) => {
      let failures = 0;
      const attempt = () => {
        if (replaced) return;
        const controller = new AbortController();
        const first = spawnAborts.size === 0;
        spawnAborts.add(controller);
        // Limit an unanswered spawn request before retrying, with capped backoff to avoid flooding the daemon.
        spawnTimer = setTimeout(() => { if (!first) controller.abort(); attempt(); }, Math.min(30_000, 5_000 * 2 ** Math.min(failures++, 3)));
        void acp.send('terminal/spawn', params, { signal: controller.signal }).then((result) => {
          if (replaced || controller.signal.aborted) return;
          const status = (result as { status?: unknown } | null)?.status;
          if (status !== 'attached' && status !== 'spawned' && !(joinOnly && status === 'gone')) {
            debugLog('webterm.spawn.error', { reason: 'invalid spawn response' });
            return;
          }
          if (spawnTimer) clearTimeout(spawnTimer);
          for (const other of spawnAborts) if (other !== controller) other.abort();
          resolve(result);
        }).catch((error) => {
          if (!controller.signal.aborted && !replaced) debugLog('webterm.spawn.error', { reason: String(error) });
        });
      };
      attempt();
    });
    void acp.ready.then(async (daemonSid) => {
      const seen = daemonSid ? await grid.ready : false;
      if (replaced) return;
      if (!daemonSid) { openShell('no-session'); return; } // handshake failed — silent
      // A shared ACP transport can already be ready before this view subscribes.
      // Its ready id is a fallback only: a newer onSession announcement wins.
      if (!sessionAnnounced) sessionIdRef.current = daemonSid;
      // The sender's ready listener runs after this callback; confirm once it
      // has recorded readySessionId, without reverting a newer onSession id.
      queueMicrotask(() => confirmInputSession(sessionIdRef.current));
      return spawnWithRetry({
        sessionId: sessionIdRef.current,
        terminalId,
        ...(cwd ? { cwd } : {}),
        ...(joinOnly ? { joinOnly: true } : {}),
        cols: term.cols,
        rows: term.rows,
        // P4 — 재attach 시 데몬측 현재 뷰포트 스냅샷 요청. 끊김-중 출력이
        // 로컬 scrollback(localStorage) 에 없어도 현재 화면은 복원.
        replay: true,
        // The shell takes this size before its screen is read: that comes in the right width, and one change is one redraw.
        ...(readOnly ? {} : { fit: seen, screen: true }),
        readUpTo: catchUp.readUpTo,
      });
    }).then((res) => {
      if (res === undefined || replaced) return;
      const r = res as { status?: string; snapshot?: string; missed?: string; shell?: string; at?: number; fixedRows?: boolean; offer?: string; afterUpdate?: boolean; gitMissing?: boolean; screen?: string; cols?: number; rows?: number };
      // Sizes only: the line is posted to the daemon's log, what the terminal shows does not belong there.
      debugLog('webterm.spawn.result', { terminalId, status: r.status, at: r.at, snapshotChars: r.snapshot?.length, screenChars: r.screen?.length, cols: r.cols, rows: r.rows, missedChars: r.missed?.length });
      const readBefore = catchUp.readUpTo;
      screen.attached = true;
      if (r.status === 'gone') {
        // No shell, so no key goes anywhere; a lost line that comes back finds the text on the screen already.
        heldKeysRef.current = null;
        if (!goneRef.current && !comesBack && r.snapshot) term.write(`${r.snapshot.split('\n').join('\r\n')}\r\n`);
        goneRef.current = true;
        setGoneIn(terminalId);
        return;
      }
      const newShell = comesBack && (r.status === 'spawned' || (r.status === 'attached' && !!readBefore && !!r.shell && r.shell !== readBefore.shell));
      if (newShell) {
        heldKeysRef.current = null;
        discardWaitingKeys('new-shell');
        term.write(newShellLine(term, wordsRef.current('A new shell started here'), r.fixedRows === true));
        setNewShellIn(terminalId);
      } else if (r.afterUpdate && !startLine) {
        // The shell of this cell ended with the update. A cell with a launcher starts that again below and needs no line.
        term.write(newShellLine(term, wordsRef.current('Elanous was updated: this is a new shell in the same folder'), r.fixedRows === true));
      }
      if (heldSince !== null && Date.now() - heldSince > HELD_KEYS_MAX_MS) discardWaitingKeys('typed-too-long-ago');
      heldSince = null;
      // 새 탭은 TerminalTabs 가 먼저 만들고 여기서는 «붙는다»(attached) — 그래서 attached 라도 화면이 아직 비어 있으면
      // (프롬프트 전) 새 셸과 같이 첫 출력을 기다린다(09-28 격리 실측: 새 탭이 attached 로 84ms 에 관문을 열었다).
      const blank = typeof r.snapshot !== 'string' || r.snapshot.trim().length === 0;
      if (r.status === 'spawned' || (r.status === 'attached' && blank && r.missed === undefined)) { waitingFirstOutput = true; if (comesBack) capShellWait(); }
      if (r.gitMissing && startLine && !startLine.startsWith('ssh ')) setGitMissingIn(terminalId);
      if (r.status === 'spawned' && startLine && pushStartLine) {
        debugLog('webterm.spawn.start-line', { terminalId, bytes: startLine.length });
        pushStartLine(startLine);
      }
      else openShell(r.status === 'attached' ? 'attached' : `status:${String(r.status)}`);
      // The size: a shell that told its own has the one of this view already, or this view, which nobody sees, takes that one
      // and changes nothing. An older daemon does not look at the size of an attach (2026-09-28: it stayed at 80x24): it is told.
      const told = typeof r.cols === 'number' && typeof r.rows === 'number' ? { cols: r.cols, rows: r.rows } : null;
      shellGrid = told ?? { cols: 0, rows: 0 };
      if (told && !readOnly && !grid.fitted) term.resize(told.cols, told.rows);
      tellShellTheSize();
      road.seen(r.missed ?? r.offer ?? '');
      if (r.missed !== undefined) {
        term.write(r.missed);
      } else if (r.status === 'attached' && r.screen && !newShell) {
        debugLog('webterm.attach.replay', { terminalId, bytes: r.screen.length });
        term.write(r.screen);
      } else if (r.status === 'attached' && typeof r.snapshot === 'string' && r.snapshot.length > 0) {
        // 화면만 지우고(ESC[2J — scrollback 보존) 데몬이 상주 보유한 현재
        // 뷰포트로 동기화. 로컬 복원 snapshot 보다 항상 최신이므로 우선.
        debugLog('webterm.attach.replay', { terminalId, bytes: r.snapshot.length });
        term.write((newShell ? '' : '\x1b[2J\x1b[H') + r.snapshot.split('\n').join('\r\n') + '\r\n');
      }
      catchUp.goOnFrom(r.shell !== undefined && r.at !== undefined ? { shell: r.shell, at: r.at } : null);
    }).catch((e) => { if (replaced) return; debugLog('webterm.spawn.error', { reason: String(e) }); if (comesBack) discardWaitingKeys('spawn-error'); catchUp.goOnFrom(catchUp.readUpTo); openShell('spawn-error'); });

    const offUpdate = acp.on('sessionUpdate', (frame) => {
      // A transport can deliver one queued frame after the view was replaced. It no longer owns the screen.
      if (replaced) return;
      const params = (frame.params ?? {}) as { sessionId?: string; update?: unknown };
      // sessionIdRef captures the post-handshake daemon-issued id —
      // envelopes with that sessionId are ours. Empty ref before
      // handshake → accept all, then narrow.
      const liveSid = sessionIdRef.current;
      if (params.sessionId && liveSid && params.sessionId !== liveSid) return;
      const u = params.update as { sessionUpdate?: string; content?: { type?: string; text?: string } } | undefined;
      if (!u || u.sessionUpdate !== 'agent_thought_chunk') return;
      const text = u.content?.type === 'text' ? u.content.text : null;
      if (!text) return;
      const env = parseElanousTermEnvelope(text);
      if (!env) return;
      if (env.method === 'terminalOutput' && env.payload.terminalId === terminalId) {
        // No log line per output chunk: each line is posted back to the daemon (5 MB in 4 panes: 6.0-10.2 s → 0.42-0.44 s).
        catchUp.output(env.payload);
        if (waitingFirstOutput) { waitingFirstOutput = false; openShell('first-output'); }
      } else if (env.method === 'terminalExit' && env.payload.terminalId === terminalId) {
        debugLog('webterm.pty.exit', { terminalId, code: env.payload.code });
        catchUp.output({ data: `\r\n\x1b[2m[exit${env.payload.code < 0 ? '' : ` ${env.payload.code}`}]\x1b[0m\r\n` });
        window.dispatchEvent?.(new CustomEvent(TERMINAL_PANES_CHANGED_EVENT)); // the list beside it asks again now
      } else if (env.method === 'terminalInputActivity' && env.payload.terminalId === terminalId) {
        // WT-M-1 — skip self-echo. Our peerId tag is in the
        // `terminal/input` payload we sent; daemon broadcasts it back.
        if (env.payload.peerId !== getPeerId()) {
          onForeignInputActivityRef.current?.({
            peerId: env.payload.peerId,
            bytes: env.payload.bytes,
            timestamp: env.payload.timestamp,
          });
        }
      }
    });

    const inputSender = createTerminalInputSender({
      send: (method, params) => acp.send(method, params),
      ready: acp.ready,
      shellReady,
      getSessionId: () => sessionIdRef.current,
      terminalId,
      getPeerId,
      hold: (data) => {
        if (readOnlyRef.current) return false;
        const held = heldKeysRef.current?.terminalId === terminalId ? heldKeysRef.current : { terminalId, text: '', chunks: [], since: heldSince ?? Date.now() };
        // Too much: nothing of it goes, a line cut in half is worse than none.
        if (held.text.length + data.length > HELD_KEYS_MAX_CHARS) { heldKeysRef.current = { terminalId, text: '', chunks: [], since: 0 }; return false; }
        heldKeysRef.current = { ...held, text: held.text + data, chunks: [...held.chunks, data] };
        comeBackNowRef.current();
        return true;
      },
      log: (event, details) => {
        debugLog(event, { reason: details.reason });
        if (details.dropped > 0) setInputError({ terminalId, dropped: details.dropped, newShell: details.reason === 'new-shell' });
      },
    });
    confirmInputSession = inputSender.confirmSession;
    discardWaitingKeys = inputSender.discardWaiting;
    keysWaitForNextLine = inputSender.lineLost;
    if (lineLost) inputSender.lineLost();
    pushStartLine = inputSender.push;
    if (heldKeysRef.current) { const held = heldKeysRef.current; heldKeysRef.current = null; if (held.terminalId === terminalId) { heldSince = held.since; for (const chunk of held.chunks) inputSender.push(chunk); } }
    const unregisterInput = readOnly ? null : registerTerminalInput(terminalId, inputSender.push);
    const unregisterHistoryView = readOnly ? null : registerTerminalHistoryView(terminalId, term);

    // WT-A-2a — keyboard input writeback. xterm.js `onData` emits the
    // standard terminal byte sequence for every key (modifyOtherKeys
    // v2 / kitty keyboard protocol when caps allow), bracketed paste
    // (DECSET 2004), focus reports (DECSET 1004). Except for a one-shot
    // software modifier, these bytes reach the daemon-side PTY verbatim.
    // Caller can opt out via readOnly.
    const dataDisposable = readOnly
      ? null
      : term.onData((data) => {
          // T-1 — server-side PreviewTerminal already responds to PTY
          // capability queries (DA / DSR / OSC color / XTWINOPS) at
          // microsecond latency, see src/preview/terminal.ts:290.
          // Forwarding the browser-side response too costs a 100-200ms
          // ACP round-trip — long enough that zsh has finished prompt
          // draw and entered stdin-read by the time it arrives, so the
          // raw bytes echo on the prompt line and corrupt subsequent
          // input. Drop them here; the server answer is authoritative.
          if (isXtermCapabilityResponse(data)) {
            debugLog('webterm.xterm.onData.capability-swallow', {
              terminalId,
            });
            return;
          }
          // Consume the toggle only for input it can transform; a focus
          // report or paste must leave Ctrl/Alt armed for the next key.
          const mods = canApplyStickyModifiers(data) ? takeStickyModifiers(terminalId) : null;
          const input = mods ? applyStickyModifiers(data, mods) : data;
          if (mods) debugLog('webterm.modbar.sticky-applied', { ctrl: mods.ctrl, alt: mods.alt});
          // No log line per key: the lines would tell how long a password is (the server writes one per terminal and minute).
          setNewShellIn(null);
          inputSender.push(input);
        });

    // WT-A-2a — resize → ACP `terminal/resize`. xterm.js fires onResize
    // after fit.fit() recomputes cols/rows on container changes. Best-
    // effort: caller may not be the active stdin owner.
    const resizeDisposable = readOnly
      ? null
      : term.onResize(({ cols, rows }) => {
          debugLog('webterm.xterm.onResize', { terminalId, cols, rows });
          tellShellTheSize();
        });

    // 폰 터치: 일반 화면은 스크롤백, 대체 화면은 xterm 휠(마우스 추적 / alternate scroll)에 맡긴다.
    const touchHost = ref.current;
    let touchStart: { y: number; viewportY: number; wheelSent: number; bufferType: 'normal' | 'alternate' } | null = null;
    const pinch = createPinchZoom();
    cancelPinchForFontChangeRef.current = (size) => {
      if (clampFontSize(size) !== term.options.fontSize) pinch.cancel();
    };
    let blockedByExtraTouch = false;
    let crossPaneSingleBlocked = false;
    let pinchInProgress = false;
    // Claim browser movement from the second local contact until this pane is empty.
    let multiTouchClaimed = false;
    const paneTouches = createPaneTouches();
    const onTouchStart = (e: TouchEvent) => {
      const touches = paneTouches(e);
      if (touches.length >= 2) multiTouchClaimed = true;
      if (touches.length > 2) { blockedByExtraTouch = true; pinchInProgress = false; touchStart = null; pinch.cancel(); }
      if (blockedByExtraTouch) return;
      if (touches.length !== 1) {
        touchStart = null;
        if (touches.length === 2) crossPaneSingleBlocked = false;
        pinchInProgress = touches.length === 2;
        pinch.start(touches, term.options.fontSize ?? 13);
        return;
      }
      pinch.cancel();
      if (e.touches.length > 1) crossPaneSingleBlocked = true;
      if (crossPaneSingleBlocked) return;
      touchStart = { y: touches[0].clientY, viewportY: term.buffer.active.viewportY, wheelSent: 0, bufferType: term.buffer.active.type };
    };
    const onTouchMove = (e: TouchEvent) => {
      const touches = paneTouches(e);
      if (touches.length >= 2) multiTouchClaimed = true;
      if (multiTouchClaimed && e.cancelable) e.preventDefault();
      if (touches.length > 2) { blockedByExtraTouch = true; pinchInProgress = false; touchStart = null; pinch.cancel(); }
      if (blockedByExtraTouch) return;
      if (touches.length !== 1) {
        const next = pinch.move(touches);
        if (next !== null) requestFontSize(next);
        return;
      }
      if (e.touches.length > 1) { crossPaneSingleBlocked = true; touchStart = null; }
      if (crossPaneSingleBlocked || !touchStart) return;
      const bufferType = term.buffer.active.type;
      if (bufferType !== touchStart.bufferType) {
        touchStart = { y: touches[0].clientY, viewportY: term.buffer.active.viewportY, wheelSent: 0, bufferType };
        return;
      }
      const screen = term.screenElement;
      const cellHeight = term.rows > 0 ? (screen?.getBoundingClientRect().height ?? 0) / term.rows : 0;
      if (!(cellHeight > 0)) return;
      const lines = bufferType === 'alternate'
        ? touchWheelLines({ startY: touchStart.y, currentY: touches[0].clientY, cellHeight, sentSteps: touchStart.wheelSent })
        : touchScrollLines({
            startY: touchStart.y,
            currentY: touches[0].clientY,
            cellHeight,
            startViewportY: touchStart.viewportY,
            currentViewportY: term.buffer.active.viewportY,
          });
      const action = touchScrollAction({ bufferType, mouseTracking: term.modes.mouseTrackingMode, lines });
      if (action.kind === 'scrollback') {
        term.scrollLines(action.lines);
        debugLog('webterm.touch-scroll', { kind: action.kind, lines: action.lines, bufferType });
      } else if (action.kind === 'wheel') {
        const target = term.element;
        if (!target) return;
        dispatchTouchWheel(target, action.steps, touches[0].clientX, touches[0].clientY);
        touchStart.wheelSent += action.steps;
        debugLog('webterm.touch-scroll', { kind: action.kind, steps: action.steps, bufferType });
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      const touches = paneTouches(e);
      if (touches.length === 0) { crossPaneSingleBlocked = false; multiTouchClaimed = false; }
      if (blockedByExtraTouch) {
        if (touches.length === 0) blockedByExtraTouch = false;
        return;
      }
      touchStart = null;
      pinch.cancel();
      // A finger left over from a pinch is still part of that gesture, not a scroll.
      if (pinchInProgress && touches.length === 1) blockedByExtraTouch = true;
      pinchInProgress = false;
      if (touches.length === 2) {
        pinchInProgress = true;
        pinch.start(touches, term.options.fontSize ?? 13);
      }
    };
    const onTouchCancel = (e: TouchEvent) => { touchStart = null; pinch.cancel(); pinchInProgress = false; const remaining = paneTouches(e).length; blockedByExtraTouch = remaining > 0; if (remaining === 0) { crossPaneSingleBlocked = false; multiTouchClaimed = false; } };
    // A foreign contact can start and end without another event reaching this
    // pane. Invalidate the old one-finger gesture immediately in capture phase.
    const onDocumentTouchStart = (e: TouchEvent) => {
      if (touchStart && e.touches.length > 1 && Array.from(e.changedTouches).some((touch) => !touchHost.contains(touch.target as Node))) {
        crossPaneSingleBlocked = true;
        touchStart = null;
      }
    };
    const touchDocument = touchHost.ownerDocument;
    touchDocument?.addEventListener('touchstart', onDocumentTouchStart, true);
    let lastZoomWheelAt: number | null = null;
    const onZoomWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (lastZoomWheelAt !== null && now - lastZoomWheelAt < 150) return;
      lastZoomWheelAt = now;
      requestFontSize((term.options.fontSize ?? 13) + (e.deltaY < 0 ? 1 : -1));
    };
    touchHost.addEventListener?.('touchstart', onTouchStart, { passive: true });
    touchHost.addEventListener?.('touchmove', onTouchMove, { passive: false });
    touchHost.addEventListener?.('touchend', onTouchEnd, { passive: true });
    touchHost.addEventListener?.('touchcancel', onTouchCancel, { passive: true });
    touchHost.addEventListener?.('wheel', onZoomWheel, { passive: false, capture: true });

    const resizeController = createXtermResizeController({
      target: ref.current,
      onImmediate: grid.changed,
    });

    return () => {
      stopKeys?.();
      try { resizeController.dispose(); } catch { /* swallow */ }
      grid.dispose();
      touchDocument?.removeEventListener('touchstart', onDocumentTouchStart, true);
      touchHost.removeEventListener?.('touchstart', onTouchStart);
      touchHost.removeEventListener?.('touchmove', onTouchMove);
      touchHost.removeEventListener?.('touchend', onTouchEnd);
      touchHost.removeEventListener?.('touchcancel', onTouchCancel);
      touchHost.removeEventListener?.('wheel', onZoomWheel, true);
      setFontSizeRef.current = () => {};
      applySharedFontSizeRef.current = () => {};
      unregisterHistoryView?.();
      unregisterInput?.();
      replaced = true;
      road.lost();
      if (spawnTimer) clearTimeout(spawnTimer);
      for (const asked of spawnAborts) asked.abort();
      if (readOnlyRef.current) inputSender.discardWaiting('read-only');
      else inputSender.handOver('connection-closed');
      inputSender.dispose();
      if (shellCap) clearTimeout(shellCap);
      offUpdate();
      offState();
      try { dataDisposable?.dispose(); } catch { /* swallow */ }
      try { resizeDisposable?.dispose(); } catch { /* swallow */ }
      try { acp.close(); } catch { /* swallow */ }
    };
    // Intentionally exclude `sessionId` and `setSessionId` — see
    // sessionIdRef above. Reconnect is driven only by terminalId /
    // readOnly toggles. `cwd` only matters when the shell is created, so it does not reconnect either.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId, readOnly, client, reconnectNonce]);

  // After the effect above, so that its listeners are gone first. A retry does not come here: only another terminal or the end.
  useEffect(() => {
    const host = hostRef.current as (HTMLDivElement & { __elanousTerm?: GhosttyTerminal }) | null;
    return () => {
      const screen = screenRef.current;
      if (!screen) return;
      screenRef.current = null;
      heldKeysRef.current = null;
      if (termRef.current === screen.term) termRef.current = null;
      if (host?.__elanousTerm === screen.term) delete host.__elanousTerm;
      try { screen.term.dispose(); } catch { /* swallow */ }
      debugLog('webterm.xterm.teardown', { terminalId });
    };
  }, [terminalId, readOnly, client]);

  const failureKind = (acpState === 'FAILED' || acpState === 'CLOSED') ? classifyAcpFailure(acpStatus.reason) : null;

  // 토큰이 바뀌면(이 탭 설정 · 다른 탭 설정 모두 · DaemonProvider 가 config 를 갈아 끼운다) «토큰 없음» 상태면 바로 다시 붙는다.
  const tokenSeenRef = useRef(config.token);
  useEffect(() => {
    if (tokenSeenRef.current === config.token) return;
    tokenSeenRef.current = config.token;
    if (failureKind === 'auth' && config.token) {
      debugLog('webterm.acp.reconnect', { terminalId, why: 'token-changed' });
      setReconnectNonce((n) => n + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.token]);

  // 잠깐의 실패(데몬 재시작 · 네트워크)면 1s→30s 간격으로 다시 붙는다. 토큰 거절은 두드리지 않는다 —
  // 대신 탭으로 돌아오거나(설정에서 토큰을 붙이고 온 경우) 네트워크가 돌아오면 한 번 다시 붙는다.
  // reconnectNonce is a dependency because a retry can fail before React shows CONNECTING: the state then goes from
  // failed to failed, and without it no next try would be planned and the terminal stayed black for good.
  useEffect(() => {
    if (failureKind === null) return;
    const retry = (why: string) => {
      reconnectAttemptRef.current += 1;
      debugLog('webterm.acp.reconnect', { terminalId, why, attempt: reconnectAttemptRef.current, reason: acpStatus.reason });
      setReconnectNonce((n) => n + 1);
    };
    const doc = typeof document === 'undefined' ? null : document;
    const win = typeof window === 'undefined' ? null : window;
    const onVisible = () => { if (doc?.visibilityState === 'visible') retry('visible'); };
    const onOnline = () => retry('online');
    // Somebody types: the next try comes at the first interval instead of after the long ones.
    const failedAt = Date.now();
    let soon: ReturnType<typeof setTimeout> | undefined;
    comeBackNowRef.current = () => {
      if (failureKind !== 'transient' || soon !== undefined) return;
      reconnectAttemptRef.current = 0;
      soon = setTimeout(() => retry('keys'), Math.max(0, reconnectDelayMs(0) - (Date.now() - failedAt)));
    };
    doc?.addEventListener?.('visibilitychange', onVisible);
    win?.addEventListener?.('online', onOnline);
    const timer = failureKind === 'transient'
      ? setTimeout(() => retry('backoff'), reconnectDelayMs(reconnectAttemptRef.current))
      : undefined;
    return () => {
      doc?.removeEventListener?.('visibilitychange', onVisible);
      win?.removeEventListener?.('online', onOnline);
      comeBackNowRef.current = () => {};
      if (soon !== undefined) clearTimeout(soon);
      if (timer !== undefined) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failureKind, terminalId, reconnectNonce]);

  // A controlled initial prop belongs to this view; only later changes are publications.
  const previousSharedFontSizeRef = useRef(sharedFontSize);
  const firstFontPropEffectRef = useRef(true);
  useEffect(() => {
    const changed = previousSharedFontSizeRef.current !== sharedFontSize;
    const initialUncontrolled = firstFontPropEffectRef.current && !controlledFontSize;
    previousSharedFontSizeRef.current = sharedFontSize;
    firstFontPropEffectRef.current = false;
    if (sharedFontSize != null && (changed || initialUncontrolled)) {
      applySharedFontSizeRef.current(sharedFontSize);
      publishTermFontSize(sharedFontSize);
    }
  }, [sharedFontSize]);

  useEffect(() => {
    if (controlledFontSize) applySharedFontSizeRef.current(sharedFontSizeRef.current!);
    let initialNotification = true;
    return subscribeTermFontSize((size) => {
      // The first notification is storage hydration, not a newer publication;
      // preserve a controlled initial prop. Later publications are authoritative
      // immediately, before React can propagate the parent's updated prop.
      if (!controlledFontSize || (!initialNotification && onFontSizeChangeRef.current === publishTermFontSize)) {
        applySharedFontSizeRef.current(size);
      } else if (controlledFontSize) {
        cancelPinchForFontChangeRef.current(size);
      }
      initialNotification = false;
    });
  }, [controlledFontSize]);

  useEffect(() => {
    if (shouldClear(previousClearRequestRef.current, clearRequest) && termRef.current) {
      termRef.current.clear();
      debugLog('webterm.controls.clear.applied', { terminalId });
    }
    previousClearRequestRef.current = clearRequest;
  }, [clearRequest, terminalId]);

  const statusLabel = acpState === 'CONNECTING'
    ? t('Connecting')
    : failureKind === 'auth' ? t('Token missing')
      : acpState === 'FAILED' ? t('Connection failed · reconnecting') : t('Connection lost · reconnecting');
  const statusTone = acpState === 'CONNECTING' ? 'text-amber-300' : 'text-red-300';

  // TERM2 — Ctrl/⌘+Shift+F 로 켜고 끈다(BT 키보드). 여러 터미널이면 포커스를 가진 것, 없으면 화면의 첫 터미널.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const owns = (): boolean => {
      const host = hostRef.current;
      if (!host) return false;
      const active = document.activeElement;
      if (active && host.contains(active)) return true;
      const anyFocused = active ? active.closest?.('[data-xterm-host]') : null;
      return !anyFocused && document.querySelector('[data-xterm-host]') === host;
    };
    const onKey = (e: KeyboardEvent) => {
      if (isFocusToggleKey(e) && owns()) {
        e.preventDefault(); e.stopPropagation();
        toggleFocusMode();
        return;
      }
      const step = fontStepKey(e);
      const term = termRef.current;
      if (step !== 0 && term && owns()) {
        e.preventDefault(); e.stopPropagation();
        setFontSizeRef.current((term.options.fontSize ?? 13) + step);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  // The header above this terminal asks for the large view or another text size.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onAsk = (event: Event) => {
      const ask = (event as CustomEvent<{ terminalId?: string; what?: string }>).detail;
      if (ask?.terminalId !== terminalId) return;
      if (ask.what === 'big') toggleFocusMode();
      else setFontSizeRef.current((termRef.current?.options.fontSize ?? 13) + (ask.what === 'larger' ? 1 : -1));
    };
    window.addEventListener?.(TERMINAL_VIEW_EVENT, onAsk);
    return () => window.removeEventListener?.(TERMINAL_VIEW_EVENT, onAsk);
  }, [terminalId]);

  useEffect(() => {
    debugLog('webterm.focus-mode', { event: focusMode ? 'on' : 'off', terminalId });
    if (typeof document === 'undefined') return;
    // 브라우저 전체 화면(폴드 크롬의 주소창까지) — 지원 안 하거나 거부돼도 화면 덮기는 그대로 된다.
    try {
      if (focusMode && !inApp && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {});
      if (!focusMode && document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    } catch { /* fullscreen is optional */ }
    if (!focusMode) return;
    termRef.current?.focus();
    const say = (big: boolean) => { try { window.dispatchEvent?.(new CustomEvent(TERMINAL_BIG_EVENT, { detail: { terminalId, big } })); } catch { /* nobody listens */ } };
    say(true);
    return () => say(false);
  }, [focusMode, inApp, terminalId]);

  return (
    <div
      ref={hostRef}
      data-xterm-host
      data-terminal-mode="own"
      onPasteCapture={(event) => {
        const { pictures, left } = readPaste(event.clipboardData);
        if (pictures.length > 0) { event.preventDefault(); event.stopPropagation(); void pictureIntake.pictures(pictures); }
        else if (left && !readOnly) setPictureStatus('Only the text was pasted. The picture copied with it was left out.');
      }}
      data-focus-mode={focusMode ? '1' : undefined}
      {...(focusMode && headed?.top ? { style: { top: headed.top, height: `calc(100dvh - ${headed.top}px)` } } : {})}
      className={focusMode ? 'fixed inset-0 z-[90] flex h-[100dvh] w-screen flex-col bg-[var(--term-bg,#0d0c08)]' : 'relative flex h-full w-full flex-col bg-[var(--term-bg,#0d0c08)]'}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1">
        {acpState !== 'OPEN' && <span data-acp-status className={`rounded px-2 py-1 text-xs ${statusTone}`}>ACP: {statusLabel}</span>}
        {!(headed && (headed.top > 0 || !focusMode)) && <details data-share-hide data-terminal-controls-menu className="relative ml-auto text-[var(--term-fg,#e9e3d4)]">
          <summary aria-label={t('Terminal options')} className="cursor-pointer px-3 py-1">…</summary>
          <div data-zoom-controls className="flex flex-wrap gap-1 bg-black px-2">
            <button type="button" aria-label={t('Decrease terminal text size')} className="min-h-11 min-w-11 px-2" onClick={() => setFontSizeRef.current((termRef.current?.options.fontSize ?? 13) - 1)}>A−</button>
            <button type="button" aria-label={t('Increase terminal text size')} className="min-h-11 min-w-11 px-2" onClick={() => setFontSizeRef.current((termRef.current?.options.fontSize ?? 13) + 1)}>A+</button>
            <button type="button" onClick={toggleFocusMode} aria-pressed={focusMode}>{focusMode ? t('Exit focus mode') : t('Focus mode')}</button>
          </div>
        </details>}
      </div>
      {pictureStatus && <div role="status" data-terminal-picture-line className="pointer-events-none absolute right-2 top-1 z-10 max-w-[90%] rounded bg-black/80 px-2 py-0.5 text-xs text-white">{pictureStatus.startsWith('Picture upload failed: ') ? `${t('Picture upload failed: {reason}').replace('{reason}', pictureStatus.slice('Picture upload failed: '.length))}` : t(pictureStatus, pictureLine.vars)}</div>}
      {failureKind === 'auth' && (
        <div role="alert" className="shrink-0 space-y-1 rounded bg-amber-950/95 px-3 py-2 text-sm text-amber-100" data-webterm-auth-missing>
          <p>{t(connectWords()[0])}</p>
          <p className="text-xs text-amber-200/90">{t(connectWords()[1])}</p>
        </div>
      )}
      {visibleInputError && (
        <div role="alert" className="shrink-0 rounded bg-red-950/95 px-3 py-2 text-sm text-red-100">
          {visibleInputError.newShell
            ? t('What you typed while the connection was lost was not run, because a new shell started ({bytes} bytes). Type it again if you still need it.', { bytes: visibleInputError.dropped })
            : t('Not everything you typed was sent: {bytes} bytes were dropped. A command may have run only in part. Check it and type it again.', { bytes: visibleInputError.dropped })}
        </div>
      )}
      {newShellIn === terminalId && (
        <div role="status" className="shrink-0 rounded bg-black/70 px-3 py-1 text-xs text-[var(--term-fg,#e9e3d4)]" data-terminal-new-shell>
          {t('A new shell started. What the old one showed is above it.')}
        </div>
      )}
      {goneIn === terminalId && (
        <div role="status" className="flex shrink-0 items-center gap-2 rounded bg-black/70 px-3 py-1 text-xs text-[var(--term-fg,#e9e3d4)]" data-terminal-gone>
          <span className="min-w-0 flex-1">{t('This terminal has ended. Its last text stands here.')}</span>
          {onOpenAgain && <button type="button" className="shrink-0 underline" onClick={onOpenAgain}>{t('Open again')}</button>}
        </div>
      )}
      {gitMissingIn === terminalId && (
        <div role="status" className="flex shrink-0 items-center gap-2 rounded bg-black/70 px-3 py-1 text-xs text-[var(--term-fg,#e9e3d4)]" data-terminal-git-missing>
          <span className="min-w-0 flex-1">{t('Some AI commands need Git. To install it: {command}', { command: 'elanous doctor --add git-bash' })}</span>
          <button type="button" className="shrink-0 underline" onClick={() => setGitMissingIn(null)}>{t('Close')}</button>
        </div>
      )}
      <div ref={ref} className="min-h-0 w-full flex-1" />
      <TerminalMenu term={shownTerm} />
      {acpState !== 'OPEN' && <span aria-live="polite" className="sr-only">ACP: {statusLabel}</span>}
    </div>
  );
}

interface AttachProps {
  terminal: DaemonTerminalSummary;
  client: Pick<DaemonClient, 'snapshotTerminal' | 'controlTerminal' | 'sendTerminalText' | 'sendTerminalKey'> & Partial<Pick<DaemonClient, 'streamTerminal' | 'sendTerminalMouse'>>;
  onClose: () => void;
}

interface LiveSession {
  closed: boolean;
  owned: boolean;
  accepting: boolean;
  queue: Promise<void>;
  takeover: Promise<void> | null;
  release: Promise<void> | null;
}

export function PtyLiveView({ terminal, client, onClose }: AttachProps) {
  const container = useRef<HTMLDivElement>(null);
  const screen = useRef<GhosttyTerminal | null>(null);
  const [shownTerm, setShownTerm] = useState<GhosttyTerminal | null>(null);
  const setFontSizeRef = useRef<(size: number) => void>(() => {});
  const sessionRef = useRef<LiveSession | null>(null);
  const stoppedRef = useRef(false);
  const [writable, setWritable] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  /** 화면을 받는 방식 — 스트림(바이트·화면 차이) 또는 한 번의 스냅숏(스트림 없는 옛 데몬 · 창이 다시 보이면 새로). */
  const [feed, setFeed] = useState<'stream-bytes' | 'stream-screen' | 'snapshot' | 'connecting'>('connecting');

  useEffect(() => {
    if (!container.current) return;
    const session: LiveSession = {
      closed: false, owned: false, accepting: false,
      queue: Promise.resolve(), takeover: null, release: null,
    };
    sessionRef.current = session;
    busyRef.current = false;
    setBusy(false);
    const source = { sourceRoot: terminal.sourceRoot?.dbPath };
    preloadTerminalFont();
    const term = new GhosttyTerminal({
      cols: 110, rows: 40,
      fontFamily: '"JetBrainsMono Nerd Font", "JetBrains Mono", monospace',
      fontSize: readTermFontSize(
        (() => { try { return window.localStorage; } catch { return null; } })(),
        typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false),
      ),
      theme: { background: '#0d0c08', foreground: '#e9e3d4', cursor: '#e9e3d4' },
      cursorBlink: false,
      disableStdin: true,
      scrollback: 0,
    });
    term.open(container.current);
    term.write('\x1b[?25l');
    screen.current = term;
    setShownTerm(term);
    const pinch = createPinchZoom();
    const applyFontSize = (size: number) => {
      const next = clampFontSize(size);
      if (next !== term.options.fontSize) pinch.cancel();
      term.options.fontSize = next;
    };
    const unsubscribeFont = typeof window === 'undefined' ? () => {} : subscribeTermFontSize(applyFontSize);
    const setFontSize = (size: number) => {
      const next = clampFontSize(size);
      if (next === term.options.fontSize) return;
      applyFontSize(next);
      if (typeof window !== 'undefined') publishTermFontSize(next);
    };
    setFontSizeRef.current = setFontSize;
    stoppedRef.current = false;
    setWritable(false);
    setMessage(null);

    const input = term.onData((data) => {
      if (!session.accepting || session.closed || !data) return;
      // The owning process already answers the program's terminal queries — the viewer's replies stay here.
      if (isXtermCapabilityResponse(data)) return;
      const key = isTerminalKeyInput(data);
      session.queue = session.queue.then(async () => {
        try {
          const result = key
            ? await client.sendTerminalKey(terminal.id, data, source)
            : await client.sendTerminalText(terminal.id, data, source);
          if (session.closed) return;
          if (result.status !== 'success') {
            if (result.status === 'denied') {
              session.accepting = false;
              setWritable(false);
              term.options.disableStdin = true;
            }
            setMessage(result.reason || `입력 실패: ${result.status}`);
          }
        } catch (error) {
          if (!session.closed) setMessage(`입력 전송 실패: ${String(error)}`);
        }
      });
    });

    // takeover 중 마우스 → PTY(🅢 #21609 `input-mouse`). 터미널이 이미 마우스를 추적하면(원 바이트 스트림으로
    // 앱의 ?1000h 를 받은 경우) 터미널이 onData 로 보내므로 여기서는 비킨다 — 두 번 보내지 않는다.
    const host = container.current;
    let mouseOffNoted = false;
    const sendMouse = (mouse: { x: number; y: number; kind: 'click' | 'scroll-up' | 'scroll-down'; button?: 'left' | 'middle' | 'right' }) => {
      session.queue = session.queue.then(async () => {
        try {
          if (!client.sendTerminalMouse) return;
          const result = await client.sendTerminalMouse(terminal.id, mouse, source);
          if (session.closed || result.status === 'success') return;
          if (isMouseModeOff(result.reason)) {
            if (mouse.kind === 'click' && !mouseOffNoted) { mouseOffNoted = true; setMessage('이 앱은 마우스를 받지 않는다(마우스 모드 꺼짐) — 키보드로 조작하세요.'); }
            return;
          }
          setMessage(result.reason || `마우스 전송 실패: ${result.status}`);
        } catch (error) {
          if (!session.closed) setMessage(`마우스 전송 실패: ${String(error)}`);
        }
      });
    };
    const cellOf = (e: MouseEvent) => {
      const screenEl = term.screenElement;
      return screenEl ? cellFromPoint(e.clientX, e.clientY, screenEl.getBoundingClientRect(), term.cols, term.rows) : null;
    };
    const forwarding = () => session.accepting && !session.closed && term.modes.mouseTrackingMode === 'none';
    const onMouseDown = (e: MouseEvent) => {
      if (!forwarding() || e.shiftKey || e.button === 2) return; // Shift + drag selects, the right button opens the menu
      const button = mouseButtonName(e.button);
      const cell = cellOf(e);
      if (!button || !cell) return;
      sendMouse({ ...cell, kind: 'click', button });
    };
    let blockedByExtraTouch = false;
    let suppressGestureDefaults = false;
    const paneTouches = createPaneTouches();
    const onTouchStart = (e: TouchEvent) => {
      const touches = paneTouches(e);
      if (touches.length >= 2) suppressGestureDefaults = true;
      if (touches.length > 2) { blockedByExtraTouch = true; pinch.cancel(); }
      if (blockedByExtraTouch) return;
      if (touches.length === 2) pinch.start(touches, term.options.fontSize ?? 13);
      else pinch.cancel();
    };
    const onTouchMove = (e: TouchEvent) => {
      const touches = paneTouches(e);
      if (touches.length >= 2) suppressGestureDefaults = true;
      if (suppressGestureDefaults && e.cancelable) e.preventDefault();
      if (touches.length > 2) { blockedByExtraTouch = true; pinch.cancel(); }
      if (blockedByExtraTouch || touches.length !== 2) return;
      const next = pinch.move(touches);
      if (next !== null) setFontSize(next);
    };
    const onTouchEnd = (e: TouchEvent) => {
      const touches = paneTouches(e);
      if (touches.length === 0) suppressGestureDefaults = false;
      if (blockedByExtraTouch) {
        if (touches.length === 0) blockedByExtraTouch = false;
        return;
      }
      pinch.cancel();
      // A remaining pinch contact cannot begin another gesture until the pane is empty.
      if (suppressGestureDefaults && touches.length === 1) blockedByExtraTouch = true;
      if (touches.length === 2) pinch.start(touches, term.options.fontSize ?? 13);
    };
    const onTouchCancel = (e: TouchEvent) => {
      pinch.cancel();
      const remaining = paneTouches(e).length;
      blockedByExtraTouch = remaining > 0;
      if (remaining === 0) suppressGestureDefaults = false;
    };
    let lastZoomWheel = -Infinity;
    const onWheel = (e: WheelEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.deltaY !== 0) {
        e.preventDefault();
        e.stopPropagation();
        const now = Date.now();
        if (now - lastZoomWheel >= 150) {
          lastZoomWheel = now;
          setFontSize((term.options.fontSize ?? 13) + (e.deltaY < 0 ? 1 : -1));
        }
        return;
      }
      if (!forwarding() || !client.sendTerminalMouse || e.deltaY === 0) return;
      const cell = cellOf(e);
      if (!cell) return;
      // 터미널은 마우스 추적이 없을 때 대체 화면에서 휠을 ↑↓ 화살표로 바꿔 보낸다 — 캡처 단계에서 가로채 막는다.
      e.preventDefault();
      e.stopPropagation();
      sendMouse({ ...cell, kind: e.deltaY < 0 ? 'scroll-up' : 'scroll-down' });
    };
    host.addEventListener?.('touchstart', onTouchStart, { passive: true });
    host.addEventListener?.('touchmove', onTouchMove, { passive: false });
    host.addEventListener?.('touchend', onTouchEnd, { passive: true });
    host.addEventListener?.('touchcancel', onTouchCancel, { passive: true });
    host.addEventListener?.('mousedown', onMouseDown, { capture: true });
    host.addEventListener?.('wheel', onWheel, { passive: false, capture: true });

    // One snapshot when there is no live stream (an older daemon or a refused stream) — no polling loop.
    const snapshotOnce = async () => {
      if (session.closed || stoppedRef.current) return;
      try {
        const result = await client.snapshotTerminal(terminal.id, { ansi: true, sourceRoot: source.sourceRoot });
        if (session.closed) return;
        const outcome = ptySnapshotOutcome(result);
        if (outcome.stopped) stoppedRef.current = true;
        if (outcome.screen !== null) term.write(outcome.screen + '\x1b[?25l');
        setMessage(outcome.message);
      } catch {
        if (!session.closed) setMessage(ptySnapshotOutcome(null).message);
      }
    };
    // 실시간 스트림을 먼저 쓴다(드라이브 RFC ⑥) — 안 되면 스냅숏 한 장. 창을 숨기면 끊고, 보이면 다시 잇는다(평소 부하 0).
    let snapshotOnly = !client.streamTerminal;
    let disposeStream: (() => void) | null = null;
    const startStream = () => {
      if (!client.streamTerminal || session.closed || snapshotOnly) return;
      setFeed('connecting');
      disposeStream = client.streamTerminal(terminal.id, { sourceRoot: source.sourceRoot }, (ev) => {
        if (session.closed) return;
        if (ev.type === 'mode') setFeed(ev.mode === 'bytes' ? 'stream-bytes' : 'stream-screen');
        else if (ev.type === 'resize') {
          if (ev.cols !== term.cols || ev.rows !== term.rows) term.resize(ev.cols, ev.rows);
        }
        else if (ev.type === 'reset' || ev.type === 'screen') { term.write(ptySnapshotReplacement(ev.screen) + '\x1b[?25l'); setMessage(null); }
        else if (ev.type === 'data') term.write(ev.chunk);
        else if (ev.type === 'end') { setMessage('PTY 가 끝났습니다'); stoppedRef.current = true; }
        else if (ev.type === 'status') setMessage(`화면 조회: ${ev.status}`);
      }, (reason) => {
        if (session.closed) return;
        debugLog('pwa.terminal.stream-fallback', { id: terminal.id, reason });
        snapshotOnly = true;
        setFeed('snapshot');
        void snapshotOnce();
      });
    };
    const onVisibility = () => {
      if (!snapshotOnly) {
        if (document.hidden) { disposeStream?.(); disposeStream = null; }
        else if (!disposeStream && !stoppedRef.current) startStream();
        return;
      }
      if (!document.hidden && !session.closed && !stoppedRef.current) void snapshotOnce();
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (snapshotOnly) { setFeed('snapshot'); void snapshotOnce(); } else startStream();
    return () => {
      session.closed = true;
      session.accepting = false;
      disposeStream?.();
      document.removeEventListener('visibilitychange', onVisibility);
      input.dispose();
      unsubscribeFont();
      setFontSizeRef.current = () => {};
      host.removeEventListener?.('touchstart', onTouchStart);
      host.removeEventListener?.('touchmove', onTouchMove);
      host.removeEventListener?.('touchend', onTouchEnd);
      host.removeEventListener?.('touchcancel', onTouchCancel);
      host.removeEventListener?.('mousedown', onMouseDown, { capture: true });
      host.removeEventListener?.('wheel', onWheel, { capture: true });
      // A takeover may still be in flight when the view is removed. Its promise
      // records ownership before this cleanup attempts the release.
      void (async () => {
        await session.takeover;
        if (session.release) await session.release;
        if (!session.owned) return;
        await session.queue;
        try {
          const result = await client.controlTerminal(terminal.id, 'release', source);
          if (result.status === 'success') session.owned = false;
        } catch { /* The view is gone; no UI remains to report an unreachable owner. */ }
      })();
      if (sessionRef.current === session) sessionRef.current = null;
      screen.current = null;
      term.dispose();
    };
  }, [client, terminal.id, terminal.sourceRoot?.dbPath]);

  const changeControl = (action: 'takeover' | 'release') => {
    const session = sessionRef.current;
    if (!session || session.closed || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const source = { sourceRoot: terminal.sourceRoot?.dbPath };
    if (action === 'release') {
      // Close the input gate synchronously, before waiting for the queued sends.
      session.accepting = false;
      if (screen.current) screen.current.options.disableStdin = true;
    }
    const operation = (async () => {
      try {
        if (action === 'release') await session.queue;
        const result = await client.controlTerminal(terminal.id, action, source);
        if (result.status === 'success') session.owned = action === 'takeover';
        if (session.closed) return;
        if (result.status === 'success') {
          session.accepting = action === 'takeover';
          setWritable(session.accepting);
          if (screen.current) screen.current.options.disableStdin = !session.accepting;
          setMessage(null);
        } else {
          if (action === 'release') {
            session.accepting = session.owned;
            if (screen.current) screen.current.options.disableStdin = !session.accepting;
          }
          setMessage(result.reason || (result.status === 'denied' ? '제어 거부: 권한이 없습니다' : `제어 실패: ${result.status}`));
        }
      } catch (error) {
        if (!session.closed) {
          if (action === 'release') {
            session.accepting = session.owned;
            if (screen.current) screen.current.options.disableStdin = !session.accepting;
          }
          setMessage(`제어 요청 실패: ${String(error)}`);
        }
      } finally {
        if (!session.closed) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    })();
    if (action === 'takeover') session.takeover = operation;
    else session.release = operation;
  };

  return (
    <section data-terminal-mode="attach" className="flex h-full min-h-0 flex-col bg-[var(--term-bg,#0d0c08)]" aria-label="PTY 라이브 화면">
      <header className="flex flex-wrap items-center gap-3 border-b border-zinc-700 px-3 py-2 text-sm text-zinc-100">
        <span className="font-mono">{terminal.id}</span>
        <span>{terminal.kind ?? 'PTY'}</span>
        <span>{writable ? '입력 가능' : '읽기 전용'}</span>
        <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300" data-pty-feed={feed} title="화면을 받는 방식">
          {feed === 'stream-bytes' ? '● 실시간' : feed === 'stream-screen' ? '● 실시간(화면)' : feed === 'snapshot' ? 'Snapshot' : '연결 중'}
        </span>
        <button type="button" disabled={busy} onClick={() => { changeControl(writable ? 'release' : 'takeover'); }}>
          {writable ? 'release' : 'takeover'}
        </button>
        <button type="button" onClick={onClose} aria-label="PTY 라이브 닫기">닫기</button>
      </header>
      {message && <p role="status" className="px-3 py-1 text-amber-300">{message}</p>}
      <div data-share-hide data-zoom-controls className="flex shrink-0 self-start gap-1 rounded bg-black/70 text-[var(--term-fg,#e9e3d4)]">
        <button type="button" aria-label="터미널 글자 작게" className="min-h-11 min-w-11 px-2" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { setFontSizeRef.current((screen.current?.options.fontSize ?? 13) - 1); if (event.detail > 0 && sessionRef.current?.accepting) screen.current?.focus(); }}>A−</button>
        <button type="button" aria-label="터미널 글자 크게" className="min-h-11 min-w-11 px-2" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { setFontSizeRef.current((screen.current?.options.fontSize ?? 13) + 1); if (event.detail > 0 && sessionRef.current?.accepting) screen.current?.focus(); }}>A+</button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={container} className="h-full overflow-auto" aria-label={`${terminal.id} 화면`} />
        <TerminalMenu term={shownTerm} />
      </div>
    </section>
  );
}

interface MirrorProps {
  sessionId: string;
}

/** How often to sweep dead surfaces (no frame within TUI_SURFACE_STALE_MS). */
const PRUNE_INTERVAL_MS = 5_000;

/** One read-only terminal per mounted mirror; each frame resets it and replays the whole screen. */
function GhosttyFrame({ frame }: { frame: string }) {
  const container = useRef<HTMLDivElement>(null);
  const term = useRef<GhosttyTerminal | null>(null);
  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const t = new GhosttyTerminal({ disableStdin: true, fontSize: 12, theme: { background: '#09090b', foreground: '#f4f4f5' } });
    t.open(host);
    term.current = t;
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => t.fit()) : null;
    observer?.observe(host);
    return () => {
      observer?.disconnect();
      if (term.current === t) term.current = null;
      t.dispose();
    };
  }, []);
  useEffect(() => {
    term.current?.reset(frame.replace(/\r?\n/g, '\r\n'));
  }, [frame]);
  return <div ref={container} className="h-full w-full" data-tui-mirror-canvas />;
}

export function TuiMirrorView({ sessionId }: MirrorProps) {
  const { client, setSessionId } = useDaemon();
  const [state, setState] = useState<TuiObserveState>(emptyTuiObserveState);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    // Session isolation is structural: TerminalPanel keys this component by
    // sessionId, so a session change REMOUNTS with fresh state (no
    // previous-session frame can flash · review must-fix · gpt-5.6-sol).
    const acp = client.connectAcp({
      ...(sessionId ? { sessionId } : {}),
      onSession: (sid) => {
        if (sid && sid !== sessionId) setSessionId(sid);
      },
    });
    debugLog('tui-mirror.attach', { sessionId });
    // Read-only: NO terminal/spawn. Just observe the fleet's frames.
    const off = acp.on('sessionUpdate', (frame) => {
      const params = (frame.params ?? {}) as { update?: unknown };
      const u = params.update as { sessionUpdate?: string; content?: { type?: string; text?: string } } | undefined;
      if (!u || u.sessionUpdate !== 'agent_thought_chunk') return;
      const text = u.content?.type === 'text' ? u.content.text : null;
      if (!text) return;
      setState((prev) => {
        return applyTuiFrameEnvelope(prev, text);
      });
    });
    // Sweep dead surfaces (a closed TUI stops emitting; terminalFrame has
    // no exit signal) so the Map + selector can't grow unbounded.
    const prune = setInterval(() => {
      setState((prev) => pruneStaleSurfaces(prev));
    }, PRUNE_INTERVAL_MS);
    // connectAcp() opens a fresh WebSocket per call — mirror XtermView's
    // teardown (unsubscribe THEN close) so toggling observe mode off never
    // leaks an orphaned daemon broadcast peer.
    return () => {
      clearInterval(prune);
      // Guard each teardown step independently so neither a throwing off()
      // nor close() propagates out of React's cleanup (or skips the other).
      try { off(); } catch { /* swallow — listener already gone */ }
      try { acp.close(); } catch { /* swallow — already closed */ }
    };
  }, [client, sessionId, setSessionId]);

  const surfaces = useMemo(() => listObserveSurfaces(state), [state]);

  // Auto-select the first (most-recently-active) surface once frames arrive.
  // `selected` holds the composite (instance, surfaceId) key.
  useEffect(() => {
    if (selected && state.has(selected)) return;
    setSelected(surfaces[0]?.key ?? null);
  }, [surfaces, selected, state]);

  const current = selected ? state.get(selected) : undefined;

  return (
    <div data-terminal-mode="mirror" className="flex h-full min-h-0 flex-col bg-[var(--term-bg,#09090b)] text-zinc-100">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2 text-xs text-zinc-400">
        <span className="font-semibold text-zinc-200">🖥 TUI 관측</span>
        <span aria-live="polite">
          {surfaces.length === 0 ? '자기신고 화면 대기 중…' : `${surfaces.length}개 화면 · 라이브 미러`}
        </span>
        {surfaces.length > 0 && (
          <select
            aria-label="관측할 TUI 화면 선택"
            className="ml-auto rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100"
            value={selected ?? ''}
            onChange={(e) => setSelected(e.target.value)}
          >
            {surfaces.map((s) => (
              <option key={s.key} value={s.key}>
                {s.surfaceId} · {s.instance}
              </option>
            ))}
          </select>
        )}
      </div>
      <div
        className="m-0 min-h-0 flex-1 overflow-hidden p-3 font-mono text-xs leading-snug text-zinc-100"
        aria-live="polite"
        aria-label="선택한 TUI 화면의 라이브 렌더 프레임"
      >
        {current ? <GhosttyFrame frame={current.frame} /> : '자기신고하는 elanous 화면이 아직 없습니다. 대시보드(elanous)를 실행하면 여기 라이브로 미러링됩니다.'}
      </div>
    </div>
  );
}
