'use client';

// DESKTOP-CHAT-AS-CELL (대표 12-06 12:5x · DESKTOP-SHELL-REDESIGN §4e ②) — the desktop window's centre as cells: the chat is
// a cell like every terminal (claude · codex · agy · eln · shell). One focus cell + a strip of the others (mini previews),
// a tab bar on narrow windows, ⌘⇧G grid. Placement = src/maturity/desktop-cell-layout.ts `cellLayout` over
// graphs/policies/desktop-layout.yaml; every cell is placed absolutely from its rectangle and keeps the same React key, so
// moving between the focus slot, the strip and the grid never remounts a running terminal or the chat. A mini shows the
// cell at the focus slot's size, scaled down and anchored at its bottom (its latest lines): the PTY keeps its size.
// The memory moves over from the old «chat ⊕ terminal split» on first load (lib/cell-layout.ts `loadCellState`).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { FolderTree, Globe, LayoutGrid, MessageSquare, Network, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus } from 'lucide-react';
import { workflowText } from '../../../../../src/ui/workflow-brand';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { startNewChat } from '@/lib/new-chat';
import { useWords } from '@/lib/screen-words';
import { useLeftMenu } from '@/lib/left-menu';
import { PageList } from '@/components/shell/PageList';
import { useDesktopViewKey, useDesktopView, useDesktopViewParts } from '@/lib/use-desktop-view';
import { AgyLauncherCheck, agyAnswered } from './AgyLauncherCheck';
import { EmptyTerminalPicker, LauncherPicker, launcherLabel } from '@/components/terminal/LauncherPicker';
import { XtermViewLazy as XtermView } from '@/components/terminal/XtermView.lazy';
import { ModifierBar } from '@/components/terminal/ModifierBar';
import { debugLog } from '@/lib/debug';
import { ConductorBar } from './ConductorBar';
import { CanvasCell } from '@/components/workflows/CanvasAgentCatalog';
import { ScreenCell, screenFrame } from './ScreenCell';
import { desktopScreens } from '../../../../../src/maturity/desktop-features';
import { browserWidgetLine } from '@/lib/browser-activity';
import { DESKTOP_MENU_TREE, useDesktopShell } from '@/lib/desktop-menu-tree';
import { askTerminalView, TERMINAL_BIG_EVENT } from '@/lib/term-focus';
import { pageFeatureStep, registerPageFeatures } from '@/lib/feature-control';
import { frameHasUnsavedEdit } from '@/lib/unsaved-edit';
import {
  chatViewFor, conductorContext, conductorPolicy, conductorTurnMeta, ConductorTurnContext, CONDUCTOR_NOTE_EVENT,
  type LineAnswer,
} from '@/lib/conductor-view';
import {
  CENTER_TERMINAL_EVENT,
  centerTerminalPolicy,
  loadCenterTerminalState,
  parseCenterTerminalAction,
} from '@/lib/center-terminal-split';
import {
  desktopSpaceCells,
  desktopSpaceFocus,
  desktopModeEntry,
  desktopModeTransition,
  desktopModeView,
  initialDesktopMode,
  requestedTerminalCount,
  DESKTOP_MODE_EVENT,
  DESKTOP_MODE_QUERY,
  NEW_CHAT_EVENT,
  NEW_CHAT_QUERY,
  REQUEST_TERMINALS_EVENT,
  SELECT_DESKTOP_MODE_EVENT,
  type DesktopModeAction,
  desktopSpacePolicy,
  FOCUS_CELL_EVENT,
  isDesktopSpaceToggleKey,
  loadDesktopSpace,
  saveDesktopSpace,
  type DesktopSpace,
} from '@/lib/desktop-space';
import {
  DESKTOP_MODE_PANEL_LINE,
  DESKTOP_SIDE_EVENT,
  applyDesktopSide,
  BOTH_SIDES_SHOWN,
  desktopSideEntry,
  desktopSidesGrid,
  foldsRightSide,
  sidesInWindow,
  loadDesktopSides,
  saveDesktopSides,
  loadOpenBeside,
  saveOpenBeside,
  sidePanelWire,
  terminalBrowserHost,
  type BrowserOpenHost,
  type DesktopSide,
  type DesktopSides,
} from '@/lib/desktop-sides';
import { newSplitTerminalId } from '@/components/terminal/pane-split-state';
import {
  defaultLauncher,
  LAST_LAUNCHER_KEY,
  pickedLauncherToStart,
  readRecentSsh,
  RECENT_SSH_KEY,
  withRecentSsh,
  launcherStartLine,
  loadPaneLayout,
  paneKeyAction,
  parseTerminalPanesCommand,
  savePaneLayout,
  TERMINAL_PANES_CHANGED_EVENT,
  TERMINAL_PANES_EVENT,
  terminalLaunchers,
  unknownLauncherStatuses,
  type DesktopTerminalLauncherStatus,
} from '@/lib/terminal-pane-tree';
import { DESKTOP_OVERVIEW } from '@/lib/desktop-overview';
import { NoticeBell } from '@/components/notices/NoticeBell';
import { AppCellFrame } from './AppCellFrame';
import { CellArea } from './CellArea';
import { ClaimTitleLine, dragStyle, noDragStyle, titleLineHeight, useTerminalTitleLine, useWindowTitle } from '@/components/shell/WindowTitleLine';
import { nativeLine, openBrowserLine } from './cell-native';
import { LOOK_ROOM_EVENT, roomIn, roomStyle, type LookRoom, type LookRoomAsk } from '@/lib/look-at-this';
import { DESKTOP_OVERVIEW_PATH } from '../../../../../src/maturity/desktop-overview';
import {
  BROWSER_CELL_ID,
  FILES_CELL_ID,
  parseNativeCellsState,
  reconcileNativeCells,
  adoptOpenedApp,
  adoptOpenedTerminal,
  applyCellAttention,
  cellPaneStatuses,
  mergeCellPaneStatuses,
  serialPoll,
  cellStatusView,
  type CellPaneStatus,
  CHAT_CELL_ID,
  CANVAS_CELL_ID,
  takeAppOpenRequest,
  takeOpenRequest,
  cellLabel,
  cellLayout,
  cellLayoutLogLine,
  cellLayoutPolicy,
  cellOrder,
  closeCell,
  focusCell,
  loadCellState,
  mintCellId,
  openCell,
  paneLayoutFromCells,
  saveCellState,
  setCellSizes,
  splitTerminalTree,
  removeTerminalTree,
  terminalSplitLeaves,
  setTerminalSplitRatio,
  canSplitTerminalPane,
  terminalSplitNeighbor,
  terminalsBeside,
  toggleGrid,
  updateCell,
  type CellKind,
  type CellSpec,
  type CellState,
} from '@/lib/cell-layout';
import { cellSplitLayout } from '@/lib/cell-split-layout';
import { sshLauncher, sshLauncherStatuses, type SshHost } from '../../../../../src/maturity/ssh-launchers';
import { DESKTOP_TERMINAL_LAUNCHERS_PATH } from '../../../../../src/maturity/desktop-terminal-launchers';
import { BROWSER_BESIDE_EVENT, BROWSER_FULL_OFF, BROWSER_PAGE_EVENT, BROWSER_RAIL_EVENT, BROWSER_RAIL_REQUEST_KEY, browserDocked, browserFullState, browserFullStep, addFullRequest, fullRequestId, fullRequestStep, keepCellsWhileFull, railBrowserRequest, settleRailBrowser, takeRailBrowserRequest, type BrowserFull, type BrowserFullEvent, type FullRequest } from '../../../../../src/maturity/desktop-browser-rail';

const mint = (kind: CellKind): string => mintCellId(kind, Date.now(), Math.random());

function sessionStore(): Storage | null {
  try { return window.sessionStorage; } catch { return null; }
}

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}
function currentProjectId(): string | null {
  try { return new URLSearchParams(window.location.search).get('project')?.trim() || null; } catch { return null; }
}

/** The terminal that takes the keys: the one in use, else the split's, else the first one on the page. */
function terminalForKeys(state: CellState | null): string | null {
  const running = desktopSpaceCells('terminal', state?.cells ?? []).filter((cell) => cell.kind === 'terminal' && cell.launcher);
  return (running.find((cell) => cell.id === state?.focus) ?? running.find((cell) => cell.id === state?.terminalSplit?.focus) ?? running[0])?.id ?? null;
}

/** A field on the screen that a person can be writing in (a terminal's own input is not one). */
function writesInField(element: Element | null): boolean {
  if (!element || element.closest('[hidden], [data-xterm-host]')) return false;
  return element.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}

type TerminalComponent = (props: { sessionId: string; terminalId: string; cwd?: string; startLine?: string; header?: { readonly top: number; readonly app: boolean }; takeInitialFocus?: () => boolean; keyTurn?: number }) => ReactNode;

/** How long a close by chat waits for the terminals' newest state; after that the last poll counts. */
const STATUS_READ_MS = 1_500;

export interface CellShellProps {
  /** The chat (the page's ChatPanel). */
  readonly children: ReactNode;
  readonly desktopSpaces?: boolean;
  readonly navigation?: (mode: DesktopSpace) => ReactNode;
  /** Tests pass their own terminal. */
  readonly Terminal?: TerminalComponent;
}

export function CellShell({ children, Terminal: TerminalProp, desktopSpaces = false, navigation }: CellShellProps) {
  const t = useWords();
  const [desktopView, chooseDesktopView] = useDesktopView();
  const [viewParts] = useDesktopViewParts();
  // The app window has one left menu (AppShell): it holds this page's list, folds it and has the one button for that.
  const leftMenu = useLeftMenu();
  const oneMenu = useRef(false);
  oneMenu.current = leftMenu !== null;
  const [simpleListOpen, setSimpleListOpen] = useState(false);
  // Simple view starts without a right side; the browser or the files asked for open it, and it can be closed again.
  // Each mode has its own: what was opened beside the chat does not appear beside the terminals, and the other way round.
  const [simpleRight, setSimpleRight] = useState<Readonly<Record<DesktopSpace, boolean>>>({ chat: false, terminal: false });
  // BROWSER-BESIDE-COMES-BACK — a page of its own (Design, Home, Settings) takes this one away; what stood beside the work stands there again after it.
  const openSimpleRight = useCallback((mode: DesktopSpace, shown = true) => {
    saveOpenBeside(sessionStore(), { simple: { ...loadOpenBeside(sessionStore()).simple, [mode]: shown } });
    setSimpleRight((now) => ({ ...now, [mode]: shown }));
  }, []);
  // The ⋯ menu goes away once a thing was chosen from it: it lies over the place where that thing opens.
  const simpleView = desktopSpaces && desktopView === 'simple';
  const simpleViewRef = useRef(simpleView);
  simpleViewRef.current = simpleView;
  useDesktopViewKey(desktopSpaces);
  const Terminal = (TerminalProp ?? XtermView) as TerminalComponent;
  const policy = cellLayoutPolicy();
  const launcherPolicy = terminalLaunchers();
  const { client, sessionId, setSessionId } = useDaemon();
  const [state, setState] = useState<CellState | null>(null);
  const [space, setSpace] = useState<DesktopSpace>(desktopSpaces ? desktopSpacePolicy.defaultSpace : 'terminal');
  const spaceRef = useRef(space);
  const terminalMode = space === 'terminal';
  const [notice, setNotice] = useState<string | null>(null);
  // DESKTOP-BROWSER-FULL — the rail's 🌐 fills the window with the browser alone; the mode (and every cell) stays underneath.
  const [full, setFull] = useState<BrowserFull>(BROWSER_FULL_OFF);
  const fullRef = useRef(full);
  /** The rail's full view asked main for the browser and it has not reported docked yet (null = no such request) — the
   *  count of main's reports since: its first answer may still say «closed» (it is opening); a later «closed» ends it. */
  const fullAsked = useRef<FullRequest | null>(null);
  /** The page's browser request counter and its per-page nonce (ids sent as «request <id>» before «open browser»; main
   *  echoes the id as `answered` — unique across pages, so a reloaded page never takes an old answer for its own). */
  const fullGen = useRef(0);
  const fullNonce = useRef(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
  // The browser as a page is a visit: what stood under it before (no browser, one at the side, a cell of its own) is so again after it.
  const underPage = useRef<{ readonly cell: boolean; side?: boolean } | null>(null);
  /** The browser is only the page's (or on its way back from it): main's report of it makes no cell. */
  const pageOnly = useRef(false);
  const enterBrowserPage = useRef(() => {});
  const leaveBrowserPage = useRef((_giveBack: boolean) => {});
  const stepFull = useCallback((event: BrowserFullEvent) => {
    // Every rail request that will open the browser gets its own id (a second click before the first answer too · r8).
    if (event.kind === 'rail' && !event.docked) fullAsked.current = addFullRequest(fullAsked.current, fullRequestId(fullNonce.current, ++fullGen.current));
    const next = browserFullStep(fullRef.current, event);
    if (next === fullRef.current) return;
    if (next.on && !fullRef.current.on) enterBrowserPage.current();
    else if (!next.on && fullRef.current.on) leaveBrowserPage.current(event.kind !== 'native');
    if (next.on !== fullRef.current.on) debugLog('desktop.browser.full', { on: next.on, via: event.kind, space: spaceRef.current });
    fullRef.current = next;
    setFull(next);
  }, []);
  const browserFull = desktopSpaces && full.on;
  const [lookRoom, setLookRoom] = useState<LookRoom | null>(null);
  useEffect(() => {
    if (!browserFull) return;
    window.dispatchEvent(new window.CustomEvent(BROWSER_PAGE_EVENT, { detail: true }));
    // LOOK-AT-THIS — the card of «Look at this» stands beside the website (under it in a narrow window); the browser stays on the screen.
    const room = (event: Event): void => {
      const ask = (event as CustomEvent<LookRoomAsk>).detail;
      if (ask.want) ask.given = roomIn(window.innerWidth);
      setLookRoom(ask.given ?? null);
    };
    window.addEventListener(LOOK_ROOM_EVENT, room);
    return () => { window.removeEventListener(LOOK_ROOM_EVENT, room); setLookRoom(null); window.dispatchEvent(new window.CustomEvent(BROWSER_PAGE_EVENT, { detail: false })); };
  }, [browserFull]);
  const view = desktopModeView(space);
  const applyMode = useCallback((next: DesktopSpace, remember: boolean) => {
    setNotice(null);
    stepFull({ kind: 'mode' });
    setSpace(next);
    spaceRef.current = next;
    if (remember) saveDesktopSpace(storage(), currentProjectId(), next);
    debugLog('desktop.space.select', { space: next });
  }, [stepFull]);
  const changeMode = useCallback((action: DesktopModeAction) => {
    const previous = spaceRef.current;
    const next = desktopModeTransition(previous, action);
    applyMode(next, action.kind !== 'new-chat');
    if (previous !== 'chat' || next !== 'terminal') return;
    if (action.kind === 'split') setNotice('Switched to Terminal because you split');
    if (action.kind === 'request-terminals') {
      openSimpleRight('terminal');
      setNotice(`Switched to Terminal because you asked for ${action.count} terminals`);
    }
  }, [applyMode, openSimpleRight]);
  useEffect(() => {
    if (!desktopSpaces) return;
    window.dispatchEvent(new window.CustomEvent(DESKTOP_MODE_EVENT, { detail: space }));
  }, [desktopSpaces, space]);

  const stateRef = useRef(state);
  const pendingTerminalFocus = useRef<{ id: string; from: Element | null; page?: boolean } | null>(null);
  stateRef.current = state;
  // TERMINAL-TAKES-THE-KEYS — when the terminals come to the front (the menu, a return from any page, a second press on Terminal),
  // the terminal in use takes what is typed. A field the person writes in keeps the keyboard.
  const [keyTurn, setKeyTurn] = useState(0);
  const [terminalAsked, setTerminalAsked] = useState(0);
  const terminalsInFront = desktopSpaces && terminalMode && !browserFull && state !== null;
  useEffect(() => {
    if (!terminalsInFront) { pendingTerminalFocus.current = null; return; }
    const id = terminalForKeys(stateRef.current);
    if (!id || writesInField(document.activeElement)) return;
    pendingTerminalFocus.current = { id, from: document.activeElement, page: true };
    setKeyTurn((turn) => turn + 1);
  }, [terminalsInFront, terminalAsked]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [launchers, setLaunchers] = useState<DesktopTerminalLauncherStatus[]>(() => unknownLauncherStatuses(launcherPolicy));
  const [agyAsk, setAgyAsk] = useState({ round: 0, failed: false });
  const [lastLauncher, setLastLauncher] = useState<string | null>(null);
  // SSH-TERMINAL-ONE-PRESS — the person's other computers, the ones opened lately first.
  const [sshHosts, setSshHosts] = useState<SshHost[]>([]);
  const [recentSsh, setRecentSsh] = useState<string[]>([]);
  const keepLauncher = useCallback((id: string): void => {
    setLastLauncher(id);
    try {
      const store = storage();
      store?.setItem(LAST_LAUNCHER_KEY, id);
      const recent = withRecentSsh(readRecentSsh(store?.getItem(RECENT_SSH_KEY) ?? null), id);
      setRecentSsh(recent);
      if (sshLauncher(id)) store?.setItem(RECENT_SSH_KEY, JSON.stringify(recent));
    } catch { /* the pick still applies */ }
  }, []);
  const [folder, setFolder] = useState<string | null>(null);
  const [folderReady, setFolderReady] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0, windowW: 0 });
  const screensShown = useRef(false);
  const [statuses, setStatuses] = useState<ReadonlyMap<string, CellPaneStatus>>(new Map());
  /** Each terminal pane's latest lines (the Overview's tail) — the conductor's «last line». */
  const [tails, setTails] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  /** An app asked to open with every cell taken and no app cell to give its place: said in one line (DESKTOP-APPS-FIND-RUN). */
  const [appRefused, setAppRefused] = useState<string | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const rightPanelRef = useRef<HTMLDivElement>(null);
  // DESKTOP-SIDE-HIDE — each mode's left list and right side, shown or hidden on their own (lib/desktop-sides.ts). Hiding
  // never unmounts: the list, the conversation and every cell stay mounted; the native side panel only leaves the screen.
  // Both modes' sides at once (read after mount — static export): a mode switch shows that mode's own sides in the same
  // render, so the side panel never gets the other mode's line in between.
  const [sidesByMode, setSidesByMode] = useState<Readonly<Record<DesktopSpace, DesktopSides>> | null>(null);
  useEffect(() => {
    if (desktopSpaces) setSidesByMode({ chat: loadDesktopSides(storage(), 'chat'), terminal: loadDesktopSides(storage(), 'terminal') });
    if (!desktopSpaces) return;
    const beside = loadOpenBeside(sessionStore()); // in the same step as the sides: the desktop hears one line, not «hidden» first
    setSimpleRight(beside.simple);
    setRightOpenHere(beside.narrow);
  }, [desktopSpaces]);
  // A narrow window folds Terminal mode's right side away until the person opens it here (sidesInWindow).
  // Opened once, it stays open while the app runs, also after a visit to Chat mode; hiding it folds it again.
  const [rightOpenHere, keepRightOpenHere] = useState(false);
  const setRightOpenHere = useCallback((open: boolean) => { keepRightOpenHere(open); saveOpenBeside(sessionStore(), { narrow: open }); }, []);
  const sides = simpleView
    ? { left: simpleListOpen, right: simpleRight[space] }
    : sidesInWindow(space, sidesByMode?.[space] ?? BOTH_SIDES_SHOWN, box.windowW, desktopSpacePolicy.rightFoldWindowPx, rightOpenHere);
  const shownRef = useRef(sides);
  shownRef.current = sides;
  const sidesRef = useRef(sidesByMode);
  sidesRef.current = sidesByMode;
  const flipSide = useCallback((side: DesktopSide, shown?: boolean) => {
    if (side === 'left' && oneMenu.current) return; // the menu's own (AppShell hears the same event)
    if (simpleViewRef.current) {
      const want = shown ?? !shownRef.current[side];
      if (side === 'left') setSimpleListOpen(want);
      else openSimpleRight(spaceRef.current, want);
      return;
    }
    const mode = spaceRef.current;
    const all = sidesRef.current ?? { chat: BOTH_SIDES_SHOWN, terminal: BOTH_SIDES_SHOWN };
    // The button answers what is on the screen. In a window that folds the right side, hiding it is for this window only.
    const want = shown ?? !shownRef.current[side];
    const folds = foldsRightSide(mode, window.innerWidth, desktopSpacePolicy.rightFoldWindowPx);
    if (side === 'right') {
      setRightOpenHere(folds && want);
      if (folds && !want) return;
    } else if (folds && want) setRightOpenHere(false); // one side at a time there
    const next = applyDesktopSide(all[mode], { side, shown: want });
    if (next === all[mode]) return;
    saveDesktopSides(storage(), mode, next);
    debugLog('desktop.side.toggle', { mode, side, shown: next[side], left: next.left, right: next.right });
    const nextAll = { ...all, [mode]: next };
    sidesRef.current = nextAll;
    setSidesByMode(nextAll);
  }, [openSimpleRight, setRightOpenHere]);
  useEffect(() => {
    if (!desktopSpaces) return;
    const onSide = (event: Event): void => { const entry = desktopSideEntry((event as CustomEvent).detail); if (entry) flipSide(entry.side, entry.shown); };
    window.addEventListener(DESKTOP_SIDE_EVENT, onSide);
    return () => window.removeEventListener(DESKTOP_SIDE_EVENT, onSide);
  }, [desktopSpaces, flipSide]);
  // The side panel's place: hidden · its own place (Chat mode · the browser filling the window) · the dock box (Terminal).
  const panelWire = sidesByMode ? sidePanelWire(space, sides, browserFull) : null;
  const panelSent = useRef('');
  useEffect(() => {
    if (!desktopSpaces || !panelWire) return;
    // One line per change: «hidden» (off screen) · «reset» (its own place) · the dock box below (Terminal mode).
    const say = (body: string): void => {
      if (panelSent.current === body) return;
      panelSent.current = body;
      console.info(`${DESKTOP_MODE_PANEL_LINE} ${body}`);
    };
    if (panelWire === 'hidden') { say('hidden'); return; }
    if (panelWire === 'reset') { say('reset'); return; }
    const pane = rightPanelRef.current;
    if (!pane) return;
    const measure = () => {
      if (typeof pane.getBoundingClientRect !== 'function') return;
      const { x, y, width, height } = pane.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      say([x, y, width, height].map(Math.round).join(','));
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(pane);
    observer?.observe(document.documentElement);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [desktopSpaces, panelWire]);
  // The page goes away: the side panel takes its own place again. A side the person closed stays closed on the next page.
  useEffect(() => () => { if (panelSent.current && panelSent.current !== 'reset') console.info(`${DESKTOP_MODE_PANEL_LINE} ${panelSent.current === 'hidden' ? 'left hidden' : 'reset'}`); }, []);

  // The project comes from the URL (?project=…), read after mount (static export: no window while prerendering).
  useEffect(() => {
    const read = (): void => {
      const id = currentProjectId();
      setProjectId(id);
      const center = loadCenterTerminalState(storage(), centerTerminalPolicy(), id);
      let loaded = loadCellState(storage(), policy, id, { panes: loadPaneLayout(storage(), launcherPolicy, id), terminalOpen: center.open }, mint, () => newSplitTerminalId(Date.now(), Math.random()));
      // The sidebar / the Overview asked to show one PTY (a one-shot request, apart from the old split's memory).
      const request = takeOpenRequest(storage(), policy, id);
      if (request) loaded = adoptOpenedTerminal(loaded, request, policy, mint);
      // The Apps screen / a pinned app asked to open an app (DESKTOP-APPS-FIND-RUN): its cell takes the focus.
      const app = takeAppOpenRequest(storage(), policy, id);
      if (app) {
        const opened = adoptOpenedApp(loaded, app, policy, mint);
        loaded = opened.state;
        setAppRefused(opened.refused ? app.name : null);
        debugLog('desktop.cells.app-open', { app: app.id, cells: loaded.cells.length, refused: opened.refused });
      }
      if (desktopSpaces) {
        const params = new URLSearchParams(window.location.search);
        // A stored open request comes from an explicit click on an existing terminal.
        const entry = desktopModeEntry(params.get(DESKTOP_MODE_QUERY)) ?? (request ? 'terminal' : null);
        const newChat = params.has(NEW_CHAT_QUERY);
        const target = entry === 'terminal' ? desktopSpaceFocus({ sessionId: params.get('pty') }) : null;
        if (target) loaded = adoptOpenedTerminal(loaded, target.sessionId, policy, mint);
        applyMode(initialDesktopMode(storage(), id, entry, newChat), entry !== null && !newChat);
        if (params.has(DESKTOP_MODE_QUERY) || newChat) {
          const url = new URL(window.location.href);
          url.searchParams.delete(DESKTOP_MODE_QUERY);
          url.searchParams.delete(NEW_CHAT_QUERY);
          if (target) url.searchParams.delete('pty');
          window.history.replaceState(window.history.state, '', url);
        }
      }
      saveCellState(storage(), policy, id, loaded);
      stateRef.current = loaded;
      setState(loaded);
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [policy, launcherPolicy, desktopSpaces, applyMode]);

  useEffect(() => { try { setLastLauncher(storage()?.getItem(LAST_LAUNCHER_KEY) ?? null); setRecentSsh(readRecentSsh(storage()?.getItem(RECENT_SSH_KEY) ?? null)); } catch { /* no memory */ } }, []);

  useEffect(() => {
    let live = true;
    void client.fetchJson<{ launchers?: DesktopTerminalLauncherStatus[]; sshHosts?: SshHost[] }>(DESKTOP_TERMINAL_LAUNCHERS_PATH).then((body) => {
      if (live && !agyAnswered(body)) setAgyAsk((ask) => ({ ...ask, failed: true }));
      if (!live || !Array.isArray(body.launchers) || body.launchers.length === 0) return;
      const hosts = Array.isArray(body.sshHosts) ? body.sshHosts : [];
      setSshHosts(hosts);
      setLaunchers([...body.launchers, ...sshLauncherStatuses(hosts)]);
    }).catch((e: unknown) => {
      if (live) setAgyAsk((ask) => ({ ...ask, failed: true }));
      debugLog('desktop.cells.launchers-error', { reason: String(e) });
    });
    return () => { live = false; };
  }, [client, agyAsk.round]);

  // DESKTOP-STATUS-VOCAB — what each terminal cell's pane is doing (the Overview's reading: running · idle · needs you ·
  // done), read while the page is visible and it has a terminal cell, at the Overview's own pace. A cell waiting for the
  // person (a trust menu, a setup question, an approval) turns ⚠ and floats to the top of the strip.
  const hasTerminal = terminalMode && !!state?.cells.some((c) => c.kind === 'terminal' && c.launcher);
  useEffect(() => {
    if (!hasTerminal) return;
    let live = true;
    // One read at a time (a slow answer can never land after a newer one), and a pane the answer leaves out keeps its word.
    const tick = serialPoll(
      () => client.fetchJson<{ panes?: Array<{ terminalId?: unknown; state?: unknown; reason?: unknown; tail?: unknown; commandRunning?: unknown }> }>(DESKTOP_OVERVIEW_PATH),
      (body) => {
        if (!live) return;
        const read = cellPaneStatuses(body.panes);
        setStatuses((prev) => mergeCellPaneStatuses(prev, read));
        setTails((prev) => {
          const next = new Map(prev);
          for (const pane of body.panes ?? []) {
            if (typeof pane.terminalId === 'string' && Array.isArray(pane.tail)) next.set(pane.terminalId, pane.tail.filter((l): l is string => typeof l === 'string'));
          }
          return next;
        });
        const s = stateRef.current;
        if (!s) return;
        const marked = applyCellAttention(s, read);
        if (marked !== s) {
          setState(marked);
          stateRef.current = marked;
          debugLog('desktop.cells.attention', { needs: marked.cells.filter((c) => c.attention).length });
        }
      },
      (e) => debugLog('desktop.cells.status-error', { reason: String(e) }),
    );
    const read = (): void => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void tick(); };
    read();
    const timer = setInterval(read, DESKTOP_OVERVIEW.page.refreshMs);
    return () => { live = false; clearInterval(timer); };
  }, [client, hasTerminal]);

  // The project's folder: every terminal cell's shell starts there (no project → the daemon's default).
  useEffect(() => {
    setFolder(null);
    setFolderReady(false);
    if (!projectId) { setFolderReady(true); return; }
    let live = true;
    void client.fetchJson<{ projects?: Array<{ id?: unknown; primaryFolder?: unknown }> }>('/v1/projects').then((body) => {
      const found = body.projects?.find((p) => p.id === projectId);
      if (live && typeof found?.primaryFolder === 'string') setFolder(found.primaryFolder);
    }).catch((e: unknown) => debugLog('desktop.cells.projects-error', { reason: String(e) }))
      .finally(() => { if (live) setFolderReady(true); });
    return () => { live = false; };
  }, [client, projectId]);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const measure = (): void => setBox({ w: el.clientWidth, h: el.clientHeight, windowW: window.innerWidth });
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [state === null]);

  const commit = useCallback((next: CellState): void => {
    setState(next);
    stateRef.current = next;
    const project = currentProjectId();
    saveCellState(storage(), policy, project, next);
    // The sidebar lists the terminal cells as before (the pane memory it reads): keep it in step.
    savePaneLayout(storage(), launcherPolicy, project, paneLayoutFromCells(next));
    window.dispatchEvent(new window.CustomEvent(TERMINAL_PANES_CHANGED_EVENT, { detail: { projectId: project } }));
  }, [policy, launcherPolicy]);

  const destroy = useCallback((terminalId: string): void => {
    if (!sessionId) return;
    void client.connectAcp({ sessionId }).send('terminal/destroy', { sessionId, terminalId })
      .catch((e: unknown) => debugLog('desktop.cells.destroy-error', { terminalId, reason: String(e) }));
  }, [client, sessionId]);

  /** A new terminal cell: a menu pick (installed) starts that agent at once; plain ⌘T keeps the multi-add flow. */
  const addTerminals = useCallback((count: number): void => {
    const current = stateRef.current;
    if (!current) return;
    let next = current;
    const available = Math.min(count, policy.cells.maxCells - current.cells.length);
    for (let index = 0; index < available; index++) {
      next = openCell(next, { id: mint('terminal'), kind: 'terminal', terminalId: newSplitTerminalId(Date.now(), Math.random()), launcher: null }, policy);
    }
    debugLog('desktop.cells.new', { kind: 'terminal', cells: next.cells.length, requested: count, added: available });
    if (next !== current) commit(next);
  }, [commit, policy]);
  /** DESKTOP-AGENT-DROPDOWN — the sidebar menu picked an installed agent: that one starts at once, no tiles step. */
  const newTerminal = useCallback((picked?: string, splitFrom?: { target: string; direction: 'right' | 'down' }): void => {
    if (!picked) { addTerminals(1); return; }
    const startNow = pickedLauncherToStart(picked, launchers);
    const s = stateRef.current;
    if (!s) return;
    const id = mint('terminal');
    const next = openCell(s, { id, kind: 'terminal', terminalId: newSplitTerminalId(Date.now(), Math.random()), launcher: startNow, ...(splitFrom ? { split: splitFrom } : {}) }, policy);
    if (startNow && next !== s) {
      // A program named in the menu skips the picker: the keys are asked for here.
      pendingTerminalFocus.current = { id, from: document.activeElement };
      keepLauncher(startNow);
    }
    debugLog('desktop.cells.new', { kind: 'terminal', cells: next.cells.length, refused: next === s, launcher: startNow });
    commit(next);
  }, [addTerminals, commit, keepLauncher, launchers, policy]);
  /** EMPTY-TERMINAL-IS-THE-PICKER — one press in the middle of an empty Terminal opens that program, and its keys go there. */
  const openPicked = useCallback((id: string): void => {
    if (!launchers.find((launcher) => launcher.id === id)?.installed) return;
    const from = document.activeElement;
    newTerminal(id);
    const opened = stateRef.current?.focus;
    if (opened) pendingTerminalFocus.current = { id: opened, from };
  }, [launchers, newTerminal]);
  /** The place is made first; the program is chosen inside it (SPLIT-ASKS-WHAT-TO-OPEN). */
  const split = useCallback((direction: 'right' | 'down' = 'right', targetId?: string) => {
    if (desktopSpaces && spaceRef.current === 'chat') changeMode({ kind: 'split' });
    const current = stateRef.current;
    const target = current?.cells.find((cell) => cell.id === (targetId ?? current.focus) && cell.kind === 'terminal');
    if (!current || !target) { newTerminal(); return; }
    const room = layoutRef.current?.slots.find((slot) => slot.id === target.id);
    const min = policy.terminalSplit;
    const tree = current.terminalSplit?.root && terminalSplitLeaves(current.terminalSplit.root).includes(target.id)
      ? current.terminalSplit.root : { kind: 'pane' as const, id: target.id };
    if (room && !canSplitTerminalPane({ kind: 'pane', id: target.id }, target.id, direction, room.w, room.h, min)) {
      setNotice(t('There is not enough room for another pane'));
      return;
    }
    const id = mint('terminal');
    const terminalId = newSplitTerminalId(Date.now(), Math.random());
    const root = tree;
    const nextRoot = splitTerminalTree(root, target.id, direction, id);
    const nextCell = openCell(current, { id, kind: 'terminal', terminalId, launcher: null }, policy);
    // Every cell is taken: nothing opens, so the split must not keep a place for it.
    if (nextCell === current) { setNotice(t('There is not enough room for another pane')); return; }
    const next = { ...nextCell, terminalSplit: { root: nextRoot, focus: id }, focus: id };
    commit(next);
    debugLog('desktop.cells.split', { direction, target: target.id, pane: id });
  }, [changeMode, commit, desktopSpaces, newTerminal, policy, t]);

  const openChat = useCallback((): void => {
    const s = stateRef.current;
    if (!s) return;
    commit(openCell(s, { id: CHAT_CELL_ID, kind: 'chat' }, policy));
  }, [commit, policy]);

  const openCanvas = useCallback((): void => {
    const s = stateRef.current;
    if (!s) return;
    commit(openCell(s, { id: CANVAS_CELL_ID, kind: 'canvas' }, policy));
  }, [commit, policy]);

  const close = useCallback((id: string): void => {
    const s = stateRef.current;
    const cell = s?.cells.find((c) => c.id === id);
    if (!s || !cell) return;
    // The browser / files are the desktop's own views: ask main to close them (the cell follows its answer).
    if (cell.kind === 'browser' || cell.kind === 'files') { nativeLine(`close ${cell.kind}`); return; }
    if (cell.kind === 'terminal' && cell.terminalId && statuses.get(cell.terminalId)?.commandRunning) {
      if (!window.confirm(t('A program is still running in this pane. Close it?'))) return;
    }
    if (cell.kind === 'terminal' && cell.launcher && cell.terminalId) destroy(cell.terminalId);
    let next = closeCell(s, id);
    if (cell.kind === 'terminal' && s.terminalSplit && terminalSplitLeaves(s.terminalSplit.root).includes(id)) {
      const root = removeTerminalTree(s.terminalSplit.root, id);
      const leaves = root ? terminalSplitLeaves(root) : [];
      next = { ...next, ...(root && leaves.length >= 2 ? { terminalSplit: { root, focus: leaves.includes(next.focus ?? '') ? next.focus : leaves[0]! } } : { terminalSplit: undefined }) };
    }
    debugLog('desktop.cells.close', { kind: cell.kind, cells: next.cells.length });
    commit(next);
  }, [commit, destroy, statuses, t]);

  const focus = useCallback((id: string): void => {
    const s = stateRef.current;
    if (s) commit(focusCell(s, id));
  }, [commit]);

  const pick = useCallback((id: string, launcherId: string): void => {
    const s = stateRef.current;
    if (!s || !launchers.find((l) => l.id === launcherId)?.installed) return;
    const next = { ...s, cells: s.cells.map((c) => (c.id === id ? { ...c, launcher: launcherId } : c)) };
    pendingTerminalFocus.current = { id, from: document.activeElement };
    keepLauncher(launcherId);
    debugLog('desktop.split.agent', { agent: launcherId, cells: next.cells.length });
    commit(focusCell(next, id));
  }, [commit, keepLauncher, launchers]);

  // Keys (they never reach a shell): ⌘T / ⌘D / ⌘⇧D new terminal cell · ⌘W close the focused cell · ⌥⌘arrows step the
  // focus through the reading order · ⌘⇧G grid. Space actions also arrive from the desktop menu and chat widgets.
  const layoutRef = useRef<ReturnType<typeof cellLayout> | null>(null);
  useEffect(() => {
    const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
    const toggleSpace = (): void => changeMode({ kind: 'toggle' });
    const onKey = (event: KeyboardEvent): void => {
      if (desktopSpaces && isDesktopSpaceToggleKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleSpace();
        return;
      }
      const action = paneKeyAction(event, isMac);
      if (spaceRef.current === 'chat' && action?.kind !== 'split') return;
      if (!action) return;
      const s = stateRef.current;
      if (!s) return;
      event.preventDefault();
      event.stopPropagation();
      if (action.kind === 'split') { if (!event.repeat) split(action.direction); }
      else if (action.kind === 'new') newTerminal();
      else if (action.kind === 'close') { if (s.focus) close(s.focus); }
      else if (action.kind === 'grid') commit(toggleGrid(s));
      else {
        const splitTarget = s.terminalSplit && s.focus ? terminalSplitNeighbor(s.terminalSplit.root, s.focus, action.direction) : null;
        if (splitTarget) { focus(splitTarget); } else {
        const order = layoutRef.current ? cellOrder(layoutRef.current) : s.cells.map((c) => c.id);
        const at = order.indexOf(s.focus ?? '');
        const step = action.direction === 'left' || action.direction === 'up' ? -1 : 1;
        const target = order[(at + step + order.length) % order.length];
        if (target) focus(target);
        }
      }
    };
    const onCenter = (event: Event): void => {
      const action = parseCenterTerminalAction((event as CustomEvent).detail);
      if (!desktopSpaces || !action) return;
      if (action === 'toggle') toggleSpace();
      else if (action === 'close') changeMode({ kind: 'back' });
    };
    const onFocusCell = (event: Event): void => {
      const request = desktopSpaceFocus((event as CustomEvent).detail);
      const s = stateRef.current;
      if (!desktopSpaces || !request || !s) return;
      if (spaceRef.current === 'chat') changeMode({ kind: 'split' });
      const next = adoptOpenedTerminal(s, request.sessionId, policy, mint);
      commit(next);
      debugLog('desktop.space.focus-cell', {
        sessionId: request.sessionId,
        focused: next.cells.find((cell) => cell.id === next.focus)?.terminalId === request.sessionId,
      });
    };
    const onPanes = (event: Event): void => {
      const command = parseTerminalPanesCommand((event as CustomEvent).detail);
      if (!command) return;
      if (spaceRef.current !== 'terminal') return;
      // DESKTOP-AGENT-DROPDOWN: the agent was picked on the menu — the new cell starts it at once (no tiles step).
      if (command.action === 'new') newTerminal(command.launcher);
      else if (command.action === 'focus') focus(command.paneId);
    };
    const onRequestTerminals = (event: Event): void => {
      const count = requestedTerminalCount((event as CustomEvent).detail);
      if (!desktopSpaces || count === null || !stateRef.current) return;
      if (spaceRef.current === 'chat') changeMode({ kind: 'request-terminals', count });
      addTerminals(count);
    };
    const onNewChat = (): void => { if (desktopSpaces) changeMode({ kind: 'new-chat' }); };
    const onSelectMode = (event: Event): void => {
      const mode = desktopModeEntry((event as CustomEvent).detail);
      if (desktopSpaces && mode) changeMode({ kind: 'select', mode });
      if (mode === 'terminal') setTerminalAsked((asked) => asked + 1);
    };
    window.addEventListener(REQUEST_TERMINALS_EVENT, onRequestTerminals);
    window.addEventListener(NEW_CHAT_EVENT, onNewChat);
    window.addEventListener(SELECT_DESKTOP_MODE_EVENT, onSelectMode);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(CENTER_TERMINAL_EVENT, onCenter);
    window.addEventListener(FOCUS_CELL_EVENT, onFocusCell);
    window.addEventListener(TERMINAL_PANES_EVENT, onPanes);
    return () => {
      window.removeEventListener(REQUEST_TERMINALS_EVENT, onRequestTerminals);
      window.removeEventListener(NEW_CHAT_EVENT, onNewChat);
      window.removeEventListener(SELECT_DESKTOP_MODE_EVENT, onSelectMode);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(CENTER_TERMINAL_EVENT, onCenter);
      window.removeEventListener(FOCUS_CELL_EVENT, onFocusCell);
      window.removeEventListener(TERMINAL_PANES_EVENT, onPanes);
    };
  }, [addTerminals, changeMode, close, commit, desktopSpaces, focus, newTerminal, policy, split]);

  const layout = useMemo(
    () => {
      if (!(terminalMode || browserFull) || !state || box.w <= 0) return null;
      const visible = browserFull ? browserFullState(state) : desktopSpaces ? { ...state, cells: desktopSpaceCells('terminal', state.cells) } : state;
      const base = cellLayout(policy, visible, box.w, box.h, { sidebar: false, windowWidth: box.windowW || box.w });
      return browserFull ? base : cellSplitLayout(base, visible.cells, box.w, box.h);
    },
    [policy, state, box, terminalMode, desktopSpaces, browserFull],
  );
  layoutRef.current = layout;
  // A terminal opened with «+» (or kept from before) takes a full-height place beside the others while there is room.
  useLayoutEffect(() => {
    if (!desktopSpaces || !terminalMode || browserFull || !state || box.w <= 0 || box.h <= 0) return;
    const next = terminalsBeside(state, policy, box.w, box.h);
    if (next !== state) commit(next);
  }, [state, box, desktopSpaces, terminalMode, browserFull, policy, commit]);
  const onTerminalDivider = useCallback((path: string, ratio: number) => {
    const current = stateRef.current;
    if (!current?.terminalSplit) return;
    commit({ ...current, terminalSplit: { ...current.terminalSplit, root: setTerminalSplitRatio(current.terminalSplit.root, path, ratio) } });
  }, [commit]);
  // DESKTOP-BROWSER-AS-CELL — the desktop main's browser and Files views are cells. Say hello once the cells are drawn (main
  // then gives the app view the whole window), fold main's reports into the cells, and tell main where those cells are.
  const [nativeTitle, setNativeTitle] = useState('');
  // DESKTOP-BROWSER-SKEW — does this desktop main speak the cells wire? (an older desktop app never answers the hello)
  const mainSpeaksCells = useRef(false);
  /** DESKTOP-TERMINAL-MODE-BROWSER-SIDE — what main last said: it reads «open browser side» · its cell hosts the browser. */
  const mainSide = useRef<{ opensSide: boolean; browserInCell: boolean; atSide?: boolean }>({ opensSide: false, browserInCell: false });
  enterBrowserPage.current = () => {
    const cell = !!stateRef.current?.cells.some((c) => c.id === BROWSER_CELL_ID);
    underPage.current = { cell, ...(mainSide.current.atSide !== undefined ? { side: mainSide.current.atSide } : {}) };
    pageOnly.current = !cell;
  };
  leaveBrowserPage.current = (giveBack: boolean) => {
    const before = underPage.current;
    underPage.current = null;
    if (!before || before.cell) return;
    if (giveBack && !before.side) nativeLine('close browser'); // its tabs stay with the app
    nativeLine('back browser side'); // its place in the window is the side again; nothing is opened by this
  };
  const [speaksCells, setSpeaksCells] = useState(false);
  const [nativeSide, setNativeSide] = useState(false);
  const loaded = state !== null;
  // A layout effect declared before the hello's: the listener is up before «hello» goes out, so main's first answer to it
  // (dedup'd on main's side — never resent) cannot land before anyone listens.
  useLayoutEffect(() => {
    if (!loaded) return;
    const onNative = (event: Event): void => {
      // DESKTOP-BROWSER-SKEW — main answered on the cells wire (it always does right after «hello»).
      if (!mainSpeaksCells.current) { mainSpeaksCells.current = true; setSpeaksCells(true); debugLog('desktop.cells.wire', { speaks: true }); }
      const detail = (event as CustomEvent).detail as {
        browser?: { side?: unknown };
        files?: { side?: unknown };
        work?: { open?: unknown };
        opensSide?: unknown;
      } | null | undefined;
      // Older desktop mains do not report Files' side or Work at all; keep the control available on that wire.
      setNativeSide(detail?.browser?.side === true || detail?.files?.side === true || detail?.work?.open === true
        || (detail != null && (typeof detail.files?.side !== 'boolean' || typeof detail.work?.open !== 'boolean')));
      const native = parseNativeCellsState(detail);
      if (native) {
        const side = detail?.browser?.side;
        mainSide.current = {
          opensSide: detail?.opensSide === true,
          browserInCell: native.browser.open || native.browser.poppedOut,
          ...(typeof side === 'boolean' ? { atSide: side } : {}),
        };
        // The first answer of all comes with the visit itself: it still tells where the browser was before.
        if (underPage.current && underPage.current.side === undefined) underPage.current.side = side === true;
      }
      const s = stateRef.current;
      if (!native || !s) return;
      setNativeTitle(native.browser.title ?? '');
      stepFull({ kind: 'native', browserOpen: native.browser.open, poppedOut: native.browser.poppedOut });
      const cellsNative = pageOnly.current ? { ...native, browser: { ...native.browser, open: false, poppedOut: false } } : native;
      if (!fullRef.current.on && (!native.browser.open || native.browser.poppedOut)) pageOnly.current = false;
      let next = reconcileNativeCells(s, cellsNative, policy, CHAT_CELL_ID);
      // DESKTOP-BROWSER-RAIL — the rail asked for the browser: it takes the focus once it is a docked cell (not while it
      // fills the window — the cells' own focus is kept for the mode it returns to · DESKTOP-BROWSER-FULL).
      const settled = settleRailBrowser(next, railAwaiting.current);
      // The full view asked for the browser: until main reports it docked, its arrival never moves the focus — even when
      // the person went Back before it came (a late answer keeps the layout they returned to).
      const asked = fullRequestStep(fullAsked.current, { docked: native.browser.open && !native.browser.poppedOut, ...(native.browser.answered !== undefined ? { answered: native.browser.answered } : {}) });
      fullAsked.current = asked.next;
      const keep = fullRef.current.on || asked.keep;
      next = keep ? keepCellsWhileFull(s, next) : settled.state;
      railAwaiting.current = settled.awaitingFocus;
      if (next !== s) {
        debugLog('desktop.cells.native', { browser: native.browser.open, poppedOut: native.browser.poppedOut, driving: native.browser.driving, files: native.files.open });
        commit(next);
      }
    };
    window.addEventListener('elanous:cells-native', onNative);
    return () => window.removeEventListener('elanous:cells-native', onNative);
  }, [loaded, commit, policy, stepFull]);
  // DESKTOP-BROWSER-RAIL — the rail's «Browser» (SidebarNav): a one-shot request in this window's session storage, read
  // after the hello (main ignores «open» before it) and again whenever the rail fires its event on this page.
  // The kept cells can still name a browser that is gone (the app was restarted, or it was closed on another page): only main knows.
  const browserIsDocked = (): boolean => mainSpeaksCells.current && browserDocked(stateRef.current);
  const railAwaiting = useRef(false);
  const railCheck = useRef(true);
  // The rail's event alone is enough on this page (a window without session storage still gets its browser).
  const railForced = useRef(false);
  useEffect(() => {
    const onRail = (): void => {
      railCheck.current = true; railForced.current = true;
      if (desktopSpaces) stepFull({ kind: 'rail', docked: browserIsDocked() });
      setState((s) => (s ? { ...s } : s));
    };
    window.addEventListener(BROWSER_RAIL_EVENT, onRail);
    return () => window.removeEventListener(BROWSER_RAIL_EVENT, onRail);
  }, [desktopSpaces, stepFull]);
  const nativeSent = useRef('');
  const helloSent = useRef(false);
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    if (!layout) {
      if (desktopSpaces && loaded && !helloSent.current) { helloSent.current = true; nativeSent.current = ''; nativeLine('hello'); }
      // No cell area drawn (chat mode): once main is in cell mode, its views have no cell to cover.
      const none = JSON.stringify({ browser: null, files: null });
      if (helloSent.current && nativeSent.current !== none) { nativeSent.current = none; nativeLine(`rects ${none}`); }
      // DESKTOP-BROWSER-FULL — the rail asked for the browser (a click on another screen leaves the request): the browser
      // fills the window over the current mode (the request stays pending and is taken once the browser box is drawn).
      if (desktopSpaces && railCheck.current
        && (railForced.current || sessionStore()?.getItem(BROWSER_RAIL_REQUEST_KEY) === 'open')) {
        stepFull({ kind: 'rail', docked: browserIsDocked() });
      }
      return;
    }
    // The hello always goes before the first «rects» (main ignores rects until hello) — and a hello resends the rects.
    if (!helloSent.current) { helloSent.current = true; nativeSent.current = ''; nativeLine('hello'); }
    if (railCheck.current) {
      railCheck.current = false;
      const s = stateRef.current;
      const asked = takeRailBrowserRequest(sessionStore()) || railForced.current;
      railForced.current = false;
      if (s && asked) {
        // DESKTOP-BROWSER-FULL — on the desktop the rail's browser fills the window; the cells keep their own focus.
        if (desktopSpaces) stepFull({ kind: 'rail', docked: browserIsDocked() });
        const step = railBrowserRequest(s, mainSpeaksCells.current);
        railAwaiting.current = desktopSpaces ? false : step.awaitingFocus;
        debugLog('desktop.cells.rail-browser', { line: step.line ?? 'focus', cells: s.cells.length, full: desktopSpaces });
        if (step.line) {
          // DESKTOP-BROWSER-FULL — number the full view's request so main's answer to it can be told from any other open.
          const newest = fullAsked.current?.ids.at(-1);
          if (newest) nativeLine(`request ${newest}`);
          openBrowserLine(mainSpeaksCells.current);
        }
        if (!desktopSpaces && step.state !== s) commit(step.state);
      }
    }
    const rectOf = (kind: 'browser' | 'files'): { x: number; y: number; width: number; height: number } | null => {
      const el = area.querySelector<HTMLElement>(`[data-cell-native="${kind}"][data-cell-native-placed="true"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
    };
    const text = JSON.stringify({ browser: rectOf('browser'), files: rectOf('files') });
    if (text === nativeSent.current) return;
    nativeSent.current = text;
    nativeLine(`rects ${text}`);
  });
  // Another page of the app has no box for the browser or the files: without this line they stay where they were, over that page.
  useLayoutEffect(() => () => {
    if (fullRef.current.on) { fullRef.current = BROWSER_FULL_OFF; leaveBrowserPage.current(true); }
    if (!helloSent.current) return;
    helloSent.current = false;
    nativeLine(`rects ${JSON.stringify({ browser: null, files: null })}`);
  }, []);

  // DESKTOP-TERMINAL-MODE-BROWSER-SIDE — Terminal mode's «Browser» opens on the right side (graphs/policies/desktop-layout.yaml
  // modes.terminal.browser_host): the centre cells stay as they are; «Open as cell» is the explicit way into the centre.
  const browserHost: BrowserOpenHost = desktopSpaces && terminalMode ? terminalBrowserHost() : 'cell';
  const openBrowser = (host: BrowserOpenHost): void => {
    pageOnly.current = false;
    debugLog('desktop.cells.browser-button', { wire: mainSpeaksCells.current ? 'cells' : 'old-desktop', host, opensSide: mainSide.current.opensSide });
    openBrowserLine(mainSpeaksCells.current, host, mainSide.current);
  };

  // «Put beside» in the browser's own bar: the page of the browser ends, and the same browser stands beside the mode one came from.
  const putBeside = useRef(() => {});
  putBeside.current = () => {
    underPage.current = null; // it is not given back as it was before the visit: the person said where it goes
    stepFull({ kind: 'mode' });
    openBrowser('side');
    flipSide('right', true);
  };
  useEffect(() => {
    if (!desktopSpaces) return;
    const beside = () => putBeside.current();
    window.addEventListener(BROWSER_BESIDE_EVENT, beside);
    return () => window.removeEventListener(BROWSER_BESIDE_EVENT, beside);
  }, [desktopSpaces]);

  const logLine = layout ? cellLayoutLogLine(layout) : '';
  useEffect(() => { if (logLine) debugLog('desktop.cells.layout', { line: logLine }); }, [logLine]);

  // DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT — the open terminal cells as the conductor sees them; a Terminal-mode turn carries
  // them (lib/chat-runtime reads the published snapshot), a Chat-mode turn does not.
  const conductor = useMemo(() => conductorContext(desktopSpaceCells('terminal', state?.cells ?? []),
    (id) => statuses.get(id)?.state, (id) => tails.get(id)), [state, statuses, tails]);
  // The chat this shell holds reads the snapshot when it sends (a ref: always the latest, no re-render of the chat).
  const turnMetaRef = useRef<ReturnType<typeof conductorTurnMeta>>(null);
  turnMetaRef.current = desktopSpaces ? conductorTurnMeta(chatViewFor(space), conductor, desktopSpaceCells('terminal', state?.cells ?? [])) : null;
  const readTurnMeta = useCallback(() => turnMetaRef.current, []);
  const writeCell = useCallback(async (terminalId: string, line: string, hint: string): Promise<LineAnswer> => {
    if (!sessionId) throw new Error('no conversation');
    return await client.connectAcp({ sessionId }).send('terminal/line', { sessionId, terminalId, line, hint }) as LineAnswer;
  }, [client, sessionId]);
  const conductorNote = useCallback((text: string): void => {
    if (!sessionId) return;
    window.dispatchEvent(new window.CustomEvent(CONDUCTOR_NOTE_EVENT, { detail: { id: `m-conductor-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text, sessionId } }));
  }, [sessionId]);

  // The focus | strip divider: drag = the focus share (clamped by the policy, remembered per project).
  const onDividerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const el = areaRef.current;
    if (!el) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const rect = el.getBoundingClientRect();
    const move = (e: PointerEvent): void => {
      const s = stateRef.current;
      if (s) { const next = setCellSizes(s, policy, { focusRatio: (e.clientX - rect.left) / rect.width }); setState(next); stateRef.current = next; }
    };
    const up = (e: PointerEvent): void => {
      target.releasePointerCapture(e.pointerId);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      if (stateRef.current) commit(stateRef.current);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  // Dual focus: drag the line between the driver (left) and the browser (right) — clamped, remembered per project.
  const onDualDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const left = layout?.slots.find((slot) => slot.role === 'dual-left');
    const right = layout?.slots.find((slot) => slot.role === 'dual-right');
    const el = areaRef.current;
    if (!left || !right || !el) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const box = el.getBoundingClientRect();
    const move = (e: PointerEvent): void => {
      const s = stateRef.current;
      if (s) { const next = setCellSizes(s, policy, { driverRatio: (e.clientX - box.left - left.x) / (left.w + right.w) }); setState(next); stateRef.current = next; }
    };
    const up = (e: PointerEvent): void => {
      target.releasePointerCapture(e.pointerId);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      if (stateRef.current) commit(stateRef.current);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  // CHAT-OPENS-EVERY-SCREEN — the desktop main asks this page to open, close or bring forward a view (the chat's feature_control).
  useEffect(() => {
    if (!desktopSpaces) return;
    return registerPageFeatures(window, async (request) => {
      // The poll may be seconds old: before a terminal closes, ask the daemon once more whether a command runs in it.
      let now = statuses;
      if (request.verb === 'close' && request.args?.confirm !== true && stateRef.current?.cells.some((c) => c.kind === 'terminal' && c.launcher)) {
        const read = await Promise.race([
          client.fetchJson<{ panes?: Parameters<typeof cellPaneStatuses>[0] }>(DESKTOP_OVERVIEW_PATH).then((body) => cellPaneStatuses(body.panes), () => null),
          new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), STATUS_READ_MS); }),
        ]);
        if (read) now = mergeCellPaneStatuses(statuses, read);
      }
      const s = stateRef.current;
      if (!s) return { ok: false, code: 'not-ready', message: 'The window is still starting. Try again in a moment.' };
      const step = pageFeatureStep(s, request, {
        policy, space: spaceRef.current, screens: desktopScreens(DESKTOP_MENU_TREE), launchers, statuses: now, mint,
        mintTerminalId: () => newSplitTerminalId(Date.now(), Math.random()),
        label: (cell) => cellLabel(cell, (id) => launcherLabel(launchers, id)),
        unsaved: (id) => frameHasUnsavedEdit(screenFrame(id)),
      });
      for (const terminalId of step.end ?? []) destroy(terminalId);
      if (step.next && step.next !== s) commit(step.next);
      // Asked for in the chat: in Simple view too the chat stays beside what it opened.
      if (step.space === 'terminal' && spaceRef.current === 'chat') openSimpleRight('terminal');
      if (step.space && step.space !== spaceRef.current) applyMode(step.space, true);
      debugLog('desktop.features.step', { feature: request.feature, verb: request.verb, ok: step.result.ok, ...(step.result.ok ? {} : { code: step.result.code }) });
      return step.result;
    });
  }, [applyMode, client, commit, desktopSpaces, destroy, launchers, openSimpleRight, policy, statuses]);

  useWindowTitle(browserFull ? nativeTitle || t('Browser') : null);
  const topLine = useTerminalTitleLine();
  const topRowRef = useRef<HTMLDivElement>(null);
  // «Only the terminal, large»: the browser on the right is a native view above the page, it steps aside meanwhile.
  const [bigTerminal, setBigTerminal] = useState<string | null>(null);
  useEffect(() => {
    const said = (event: Event): void => { const d = (event as CustomEvent<{ terminalId?: string; big?: boolean }>).detail; setBigTerminal(d?.big && d.terminalId ? d.terminalId : null); };
    window.addEventListener(TERMINAL_BIG_EVENT, said);
    return () => window.removeEventListener(TERMINAL_BIG_EVENT, said);
  }, []);
  const inDesktopApp = useDesktopShell().desktop;
  useEffect(() => {
    if (!bigTerminal || !inDesktopApp) return;
    console.log(browserWidgetLine('cover'));
    return () => { console.log(browserWidgetLine('uncover')); };
  }, [bigTerminal, inDesktopApp]);
  if (!state && !desktopSpaces) return <div className="relative h-full min-h-0 min-w-0">{children}</div>;
  const dualLeft = layout?.slots.find((slot) => slot.role === 'dual-left') ?? null;
  const chatOpen = state?.cells.some((c) => c.id === CHAT_CELL_ID);
  const atLimit = !!state && state.cells.length >= policy.cells.maxCells;
  // The browser cell's header carries its page title (a folded strip row shows only the header).
  const label = (cell: CellSpec): string => (cell.kind === 'browser' && nativeTitle ? `${t('Browser')} · ${nativeTitle}` : t(cell.kind === 'screen' ? cell.screen?.label ?? '' : cellLabel(cell, (id) => launcherLabel(launchers, id))));

  // TERMINAL-TEAM — the terminal of a team ended with the service: on the person's press its tile becomes an ordinary one with a new shell.
  const openAgain = (id: string): void => {
    const s = stateRef.current;
    if (s) commit({ ...s, cells: s.cells.map((c) => (c.id === id ? { ...c, terminalId: newSplitTerminalId(Date.now(), Math.random()), joined: false } : c)) });
  };

  const renderBody = (cell: CellSpec): ReactNode => {
    if (cell.kind === 'chat') return children;
    if (cell.kind === 'terminal') {
      if (!cell.terminalId) return null;
      if (cell.launcher === null || cell.launcher === undefined) {
        return <LauncherPicker launchers={launchers} sshHosts={sshHosts} recentSsh={recentSsh} defaultId={defaultLauncher(launchers, lastLauncher)} autoFocus={state?.focus === cell.id} onPick={(id) => pick(cell.id, id)} />;
      }
      if (!folderReady || !sessionId) return null;
      const launcherStatus = launchers.find((launcher) => launcher.id === cell.launcher);
      if (launcherStatus?.blockedReason) return <p role="status" className="p-3 text-xs">{launcherStatus.blockedReason}</p>;
      if (cell.launcher === 'agy' && launcherStatus?.resolvedPath === undefined) return <AgyLauncherCheck failed={agyAsk.failed} onRetry={() => setAgyAsk((ask) => ({ round: ask.round + 1, failed: false }))} />;
      const startLine = launcherStartLine(launcherPolicy, cell.launcher, launchers);
      return (
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col">
          <div className="min-h-0 w-full min-w-0 flex-1"><Terminal key={cell.terminalId} sessionId={sessionId} terminalId={cell.terminalId} {...(folder ? { cwd: folder } : {})} {...(startLine ? { startLine } : {})} {...(cell.joined ? { joinOnly: true, onOpenAgain: () => openAgain(cell.id) } : {})} {...(desktopSpaces ? { header: { top: topLine ? titleLineHeight : 0, app: inDesktopApp } } : {})} takeInitialFocus={() => {
            const pending = pendingTerminalFocus.current;
            if (!pending || pending.id !== cell.id) return false;
            pendingTerminalFocus.current = null;
            const active = document.activeElement;
            return (pending.page || stateRef.current?.focus === cell.id) && (active === pending.from || active === document.body);
          }} keyTurn={keyTurn} /></div>
          {/* Esc, Tab, Ctrl and the arrows an on-screen keyboard does not have. */}
          <div className="hidden shrink-0 group-data-[keyboard=up]/shell:block"><ModifierBar terminalId={cell.terminalId} onScreenKeyboard /></div>
        </div>
      );
    }
    if (cell.kind === 'app' && cell.app) return <AppCellFrame app={cell.app} />;
    if (cell.kind === 'canvas') return <CanvasCell empty={<ScreenCell cellId={cell.id} screen={{ id: 'weave', label: 'Weave canvas', route: '/editor' }} />} />;
    if (cell.kind === 'screen' && cell.screen) return <ScreenCell cellId={cell.id} screen={cell.screen} />;
    if (cell.kind !== 'browser' && cell.kind !== 'files') return null;
    // The desktop's own view covers this box (main places it from the «rects» line); in the strip the view steps away and
    // the box says what is there.
    const placed = !!layout?.slots.some((slot) => slot.id === cell.id);
    return (
      <div data-cell-native={cell.kind} data-cell-native-placed={placed ? 'true' : undefined} className="flex h-full w-full items-center justify-center bg-muted/20 px-2 text-center text-xs text-muted-foreground">
        {cell.kind === 'browser' ? (nativeTitle || t('Browser')) : t('Files')}
      </div>
    );
  };

  const cells = state?.cells ?? [];
  const chatView = chatViewFor(space);
  const focusedApp = cells.find((cell) => cell.id === state?.focus && cell.kind === 'app');
  const displayCells = desktopSpaces ? desktopSpaceCells('terminal', cells)
    : chatOpen ? cells : [...cells, { id: CHAT_CELL_ID, kind: 'chat' } as const];
  // DESKTOP-BROWSER-FULL — every terminal cell stays mounted (hidden, no slot) under the browser that fills the window.
  const fullBrowser = browserFull && state ? browserFullState(state).cells[0]! : null;
  // CLOSE-ASKS-WHEN-UNSURE — a screen that was shown stays mounted (hidden) in Chat mode: going there and back must not lose what was typed in it.
  if (terminalMode) screensShown.current = true;
  const areaCells = fullBrowser ? [...displayCells.filter((c) => c.id !== BROWSER_CELL_ID), fullBrowser] : terminalMode ? displayCells
    : screensShown.current ? displayCells.filter((c) => c.kind === 'screen' || c.kind === 'canvas') : [];
  const hasRightSide = terminalMode || nativeSide;
  const sideButton = (side: DesktopSide) => {
    // CHAT-RIGHT-SIDE-MARK-OPENS-SOMETHING — in Chat mode with nothing beside the chat, the right-side mark is hidden.
    if (side === 'right' && !hasRightSide) return null;
    const shown = sides[side];
    const Icon = side === 'left' ? (shown ? PanelLeftClose : PanelLeftOpen) : (shown ? PanelRightClose : PanelRightOpen);
    const name = t(`${shown ? 'Hide' : 'Show'} the ${side} side`);
    return (
      <button type="button" style={noDragStyle} data-el={`desktop.side.${side}.toggle`} aria-pressed={!shown} aria-label={name} title={name} onClick={() => flipSide(side)}
        className={`inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground`}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    );
  };
  const newButton = (
    <button type="button" style={noDragStyle} data-el="desktop.view.new" aria-label={t('New')} title={t('New')} onClick={() => terminalMode ? newTerminal() : startNewChat(setSessionId)}
      className="inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><Plus className="h-4 w-4" aria-hidden="true" /></button>
  );
  // The desktop app puts its sign-in button here (apps/desktop/src/desktop-sign-in.ts). With the one left menu it always stands
  // in that menu's foot: here it lay over the name and the marks of a terminal.
  const signInPlace = <span style={noDragStyle} className="ml-auto" data-el={leftMenu ? undefined : 'desktop.view.sign-in'} />;
  // CEO 12-28 (C): Simple view keeps no row above the terminals. Chat and Terminal are in the left rail, splitting is in every
  // terminal's header, the menu's entries are in the rail and in Settings; the two side marks and «+» stand in the corner headers.
  const rowless = simpleView && terminalMode && !browserFull && !!layout?.slots.length && displayCells.length > 0;
  const small = 'flex shrink-0 items-center [&>button]:h-5 [&>button]:w-5';
  const corners = rowless ? {
    left: navigation && !leftMenu ? <span className={small} onClick={(event) => event.stopPropagation()}>{sideButton('left')}</span> : null,
    middle: <>{signInPlace}{!leftMenu && <span className={small} style={noDragStyle} onClick={(event) => event.stopPropagation()}><NoticeBell /></span>}</>,
    right: <span className={`${small} gap-1 border-l border-border pl-1.5`} onClick={(event) => event.stopPropagation()}>{newButton}{sideButton('right')}</span>,
  } : undefined;
  const center = (
      <div ref={areaRef} data-cells={cells.length} data-cells-view={layout?.view ?? 'focus'} data-cells-strip={layout?.stripAs ?? 'none'} className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {rowless && <ClaimTitleLine area={areaRef} />}
        {terminalMode && !browserFull && appRefused && <p role="alert" data-elanous-app-refused className="absolute left-1/2 top-2 z-30 -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-1.5 text-xs shadow">
          {t('No room for {name} — close a cell, then run it again from Apps.', { name: appRefused })} <button type="button" className="ml-2 underline" onClick={() => setAppRefused(null)}>{t('Dismiss')}</button></p>}
        <CellArea cells={areaCells} bareId={fullBrowser ? BROWSER_CELL_ID : undefined} focusId={fullBrowser ? BROWSER_CELL_ID : state?.focus ?? null} layout={layout} policy={policy} box={box} label={label} renderBody={renderBody} onFocus={focus} onClose={close} onSplit={desktopSpaces ? split : undefined} terminalView={desktopSpaces ? { big: bigTerminal, ask: askTerminalView } : undefined} terminalDividers={layout?.terminalDividers ?? []} onTerminalDivider={onTerminalDivider} corners={corners} titleLine={rowless ? topLine : undefined}
          status={(cell) => (cell.terminalId ? cellStatusView(statuses.get(cell.terminalId)) : null)} />
        {state && layout?.stripAs === 'column' && layout.strip && layout.view === 'focus' && (
          <div role="separator" aria-orientation="vertical" aria-label={t('Resize the focus cell')} onPointerDown={onDividerDown}
            onDoubleClick={() => commit(setCellSizes({ ...state, sizes: { ...state.sizes, focusRatio: null } }, policy, {}))}
            style={{ position: 'absolute', left: layout.strip.x - 3, top: 0, width: 6, height: layout.strip.h }}
            className="z-10 cursor-col-resize hover:bg-primary/40" />
        )}
        {state && dualLeft && (
          <div role="separator" aria-orientation="vertical" aria-label={t('Resize the browser beside its driver')} onPointerDown={onDualDown}
            onDoubleClick={() => commit({ ...state, sizes: { ...state.sizes, driverRatio: null } })}
            style={{ position: 'absolute', left: dualLeft.x + dualLeft.w - 3, top: dualLeft.y, width: 6, height: dualLeft.h }}
            className="z-10 cursor-col-resize hover:bg-primary/40" />
        )}
        {/* The cell buttons sit on the strip (a native browser view in the focus slot would cover the centre's corner). */}
        {terminalMode && !browserFull && (!simpleView || viewParts.bottom) && <div className="absolute bottom-2 z-20 flex flex-wrap items-center justify-end gap-1 group-data-[keyboard=up]/shell:hidden"
          style={layout?.stripAs === 'column' && layout.strip ? { left: layout.strip.x + 4, right: 8 } : { right: 8 }}>
          {!desktopSpaces && !chatOpen && (
            <button type="button" onClick={openChat} title={t('Show the chat')} aria-label={t('Show the chat')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" /> {t('Chat')}
            </button>
          )}
          {/* DESKTOP-TERMINAL-MODE-BROWSER-SIDE — with the side host the button also shows while the browser is a docked cell:
              it moves that same browser to the right side (the other cells keep their places). */}
          {state && (browserHost === 'side' || !state.cells.some((c) => c.id === BROWSER_CELL_ID && !c.poppedOut)) && (
            <button type="button" data-el="desktop.cells.browser" data-browser-host={browserHost} onClick={() => { fullAsked.current = null; openBrowser(browserHost); }} title={t(browserHost === 'side' ? 'Open the browser on the right side (⌘⇧B)' : 'Open the browser (⌘⇧B)')} aria-label={t('Open the browser')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" /> {t('Browser')}
            </button>
          )}
          {state && browserHost === 'side' && !state.cells.some((c) => c.id === BROWSER_CELL_ID && !c.poppedOut) && (
            <button type="button" data-el="desktop.cells.browser-as-cell" onClick={() => { fullAsked.current = null; openBrowser('cell'); }} title={t('Open the browser as a cell in the centre')} aria-label={t('Open the browser as a cell')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" /> {t('Open as cell')}
            </button>
          )}
          {state && speaksCells && !state.cells.some((c) => c.id === FILES_CELL_ID) && (
            <button type="button" onClick={() => nativeLine('open files')} title={t('Open the files as a cell (⌘⇧E)')} aria-label={t('Open the files')}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <FolderTree className="h-3.5 w-3.5" aria-hidden="true" /> {t('Files')}
            </button>
          )}
          {state && !state.cells.some((c) => c.id === CANVAS_CELL_ID) && (
            <button type="button" disabled={atLimit} onClick={openCanvas} title={t('Open the {name} canvas as a cell', { name: workflowText('workflow.brand') })} aria-label={t('Open the {name} canvas', { name: workflowText('workflow.brand') })}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground disabled:opacity-40">
              <Network className="h-3.5 w-3.5" aria-hidden="true" /> {workflowText('workflow.brand')}
            </button>
          )}
          <button type="button" disabled={atLimit} onClick={() => newTerminal()} title={atLimit ? t('At most {count} cells', { count: policy.cells.maxCells }) : t('New terminal cell (⌘T)')} aria-label={t('New terminal cell')}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground disabled:opacity-40">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Terminal')}
          </button>
          {state && displayCells.length > 1 && (
            <button type="button" aria-pressed={state.view === 'grid'} onClick={() => commit(toggleGrid(state))} title={t('See all cells at once (⌘⇧G)')} aria-label={t('Grid of all cells')}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background/90 shadow-sm hover:bg-muted ${state.view === 'grid' ? 'text-foreground' : 'text-muted-foreground'}`}>
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
          )}
        </div>}
      </div>
  );
  if (!desktopSpaces) return <div className="flex h-full min-h-0 min-w-0 flex-col">{center}</div>;

  // The desktop says that its side panel holds nothing: the answers get that room. Until it speaks, the panel keeps its place.
  const grid = desktopSidesGrid(space, sides, desktopSpacePolicy, speaksCells && !nativeSide);
  return (
    <div data-desktop-space={space} data-desktop-full={browserFull ? 'browser' : undefined} className="flex h-full min-h-0 min-w-0 flex-col">
      {/* DESKTOP-BROWSER-FULL — the browser from the menu is a page like every other: its name stands in the window's first line, one goes
          elsewhere by the menu, and the mode under it is kept as it was. */}
      {browserFull || rowless ? null : (
      // The chat page and an empty terminal page: in the app this row is the title line of the window (CEO 12-28), in a browser it stays a row.
      <div ref={topRowRef} role="group" aria-label={t('Desktop mode')} data-window-title-line={topLine ? '' : undefined}
        style={topLine ? { ...dragStyle, height: titleLineHeight, ...(topLine.full ? {} : { paddingLeft: Math.max(topLine.inset, 8) }) } : undefined}
        className={`flex shrink-0 items-center gap-1 border-b border-border px-2 ${topLine ? 'bg-background [&_button]:h-5 [&_button]:py-0' : 'py-1'}`}>
        <ClaimTitleLine area={topRowRef} />
        {navigation && !leftMenu && sideButton('left')}
        {/* Chat and Terminal are pages of the menu; where there is no menu, they are chosen here. */}
        {!simpleView && !leftMenu && <>
        <button type="button" style={noDragStyle} aria-pressed={!terminalMode} title={desktopSpacePolicy.toggleKey} onClick={() => changeMode({ kind: 'select', mode: 'chat' })}
          className="rounded px-2 py-1 text-xs hover:bg-muted aria-pressed:bg-muted aria-pressed:font-semibold">{t('Chat')}</button>
        <button type="button" style={noDragStyle} aria-pressed={terminalMode} title={desktopSpacePolicy.toggleKey} onClick={() => changeMode({ kind: 'select', mode: 'terminal' })}
          className="rounded px-2 py-1 text-xs hover:bg-muted aria-pressed:bg-muted aria-pressed:font-semibold">{t('Terminal')}</button>
        </>}
        {simpleView && <>{signInPlace}{!leftMenu && <span style={noDragStyle} className="inline-flex"><NoticeBell /></span>}{newButton}</>}
        {!simpleView && <>
          {signInPlace}
          <button type="button" style={noDragStyle} data-el="desktop.view.to-simple" onClick={() => chooseDesktopView('simple')} className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">{t('Simple')}</button>
        </>}
        {!simpleView && !terminalMode && <details style={noDragStyle} className="relative">
          <summary aria-label={t('Chat cell options')} className="cursor-pointer list-none rounded px-2 hover:bg-muted">⋯</summary>
          <button type="button" className="absolute right-0 z-30 whitespace-nowrap rounded border bg-popover px-3 py-1 shadow" onClick={() => split('right')}>{t('Split')}</button>
        </details>}
        {/* A folded side keeps its small mark, in the simple view too (CEO 12-27): left and right alike. */}
        {sideButton('right')}
      </div>
      )}
      {notice && !browserFull && <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-sm">
        <span role="status">{notice} ·</span>
        {leftMenu ? <button type="button" className="underline" onClick={() => setNotice(null)}>{t('Dismiss')}</button>
          : <button type="button" className="underline" onClick={() => changeMode({ kind: 'back' })}>{t('Back to chat')}</button>}
      </div>}
      <div className="flex min-h-0 flex-1" data-look-room={lookRoom ?? undefined} style={roomStyle(lookRoom)}>
        {navigation && !browserFull && <PageList data-el="side.left" data-side-shown={sides.left ? 'true' : 'false'} data-desktop-list={view.leftList} style={{ width: policy.sidebar.widthPx }}
          className={`hidden min-h-0 shrink-0 border-r border-border ${sides.left ? 'md:flex md:flex-col' : ''}`}><div data-desktop-list={leftMenu ? view.leftList : undefined} className="min-h-0 flex-1">{navigation(space)}</div></PageList>}
        <div className="grid min-h-0 min-w-0 flex-1 motion-safe:transition-[grid-template-columns,grid-template-rows] motion-reduce:transition-none"
          style={{
            gridTemplateColumns: browserFull ? '100% 0%' : grid.columns,
            gridTemplateRows: browserFull ? '100% 0%' : grid.rows,
            transitionDuration: `${desktopSpacePolicy.transitionMs}ms`,
          }}>
          <div hidden={!terminalMode && !browserFull} className="col-start-1 row-span-2 row-start-1 min-h-0 min-w-0 overflow-hidden">
            <div className="relative flex h-full min-h-0 flex-col">
              {center}
              {terminalMode && !browserFull && state && displayCells.length === 0 && (
                <EmptyTerminalPicker launchers={launchers} sshHosts={sshHosts} recentSsh={recentSsh} defaultId={defaultLauncher(launchers, lastLauncher)} onPick={openPicked} />
              )}
            </div>
          </div>
          <section hidden={browserFull || (terminalMode && !grid.rightColumn)} data-el={terminalMode ? 'side.right' : undefined} aria-label={t('Conversation')} data-chat-placement={view.chatPlacement} data-chat-view={chatView} data-conversation-id={sessionId}
            className="relative col-start-2 row-start-1 flex min-h-0 min-w-0 flex-col overflow-hidden">
            <ConductorBar view={chatView} context={conductor} emptyNote={conductorPolicy().emptyNote} write={writeCell} onFocus={focus} onNote={conductorNote} />
            <div className="relative min-h-0 flex-1"><ConductorTurnContext.Provider value={readTurnMeta}>{children}</ConductorTurnContext.Provider></div>
            {!terminalMode && focusedApp && <div className="absolute inset-0 flex flex-col bg-background">
              <button type="button" className="self-end px-3 py-1 text-sm" onClick={() => close(focusedApp.id)}>{t('Close {name}', { name: label(focusedApp) })}</button>
              <div className="relative min-h-0 flex-1">{renderBody(focusedApp)}</div>
            </div>}
          </section>
          <div ref={rightPanelRef} hidden={!grid.rightColumn || browserFull} aria-hidden="true" className="col-start-2 row-start-2 min-h-0 min-w-0" />
        </div>
      </div>
    </div>
  );
}

export { CellArea, type CellAreaProps } from './CellArea';
