'use client';

// DESKTOP-CHAT-AS-CELL (대표 12-06 12:5x · DESKTOP-SHELL-REDESIGN §4e ②) — the desktop window's centre as cells: the chat is
// a cell like every terminal (claude · codex · agy · eln · shell). One focus cell + a strip of the others (mini previews),
// a tab bar on narrow windows, ⌘⇧G grid. Placement = src/maturity/desktop-cell-layout.ts `cellLayout` over
// graphs/policies/desktop-layout.yaml; every cell is placed absolutely from its rectangle and keeps the same React key, so
// moving between the focus slot, the strip and the grid never remounts a running terminal or the chat. A mini shows the
// cell at the focus slot's size, scaled down and anchored at its bottom (its latest lines): the PTY keeps its size.
// The memory moves over from the old «chat ⊕ terminal split» on first load (lib/cell-layout.ts `loadCellState`).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { ExternalLink, FolderTree, Globe, LayoutGrid, MessageSquare, Network, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus, SquareTerminal, X } from 'lucide-react';
import { parse as parseYaml } from 'yaml';
import personalSpaceYaml from '../../../../../graphs/policies/member-personal-space.yaml';
import { workflowText } from '../../../../../src/ui/workflow-brand';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { LauncherPicker, launcherLabel } from '@/components/terminal/LauncherPicker';
import { XtermViewLazy as XtermView } from '@/components/terminal/XtermView.lazy';
import { debugLog } from '@/lib/debug';
import { getPeerId } from '@/lib/peer-id';
import { ConductorBar } from './ConductorBar';
import { CanvasCell } from '@/components/workflows/CanvasAgentCatalog';
import {
  chatViewFor, conductorContext, conductorPolicy, conductorTurnMeta, ConductorTurnContext, CONDUCTOR_NOTE_EVENT,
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
  loadDesktopSides,
  saveDesktopSides,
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
import { STATUS_COLOR } from '@/lib/desktop-home';
import { DESKTOP_OVERVIEW_PATH } from '../../../../../src/maturity/desktop-overview';
import {
  BROWSER_CELL_ID,
  FILES_CELL_ID,
  parseNativeCellsState,
  reconcileNativeCells,
  adoptOpenedApp,
  appFrameAllow,
  appFrameName,
  appFrameSandbox,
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
  stripItemRects,
  toggleGrid,
  updateCell,
  type CellKind,
  type CellRect,
  type CellSpec,
  type CellState,
  type CellLayout,
  type CellStatusView,
  type DesktopCellLayoutPolicy,
} from '@/lib/cell-layout';
import { DESKTOP_TERMINAL_LAUNCHERS_PATH } from '../../../../../src/maturity/desktop-terminal-launchers';
import { BROWSER_FULL_OFF, BROWSER_RAIL_EVENT, BROWSER_RAIL_REQUEST_KEY, browserDocked, browserFullState, browserFullStep, browserOpenConsoleLines, addFullRequest, type BrowserOpenMain, fullRequestId, fullRequestStep, keepCellsWhileFull, railBrowserRequest, settleRailBrowser, takeRailBrowserRequest, type BrowserFull, type BrowserFullEvent, type FullRequest } from '../../../../../src/maturity/desktop-browser-rail';

const mint = (kind: CellKind): string => mintCellId(kind, Date.now(), Math.random());

/** One line to the desktop main (apps/desktop/src/cell-host.ts reads the app page's console). */
function nativeLine(body: string): void {
  // eslint-disable-next-line no-console -- the console is the wire to the desktop main process
  console.info(`elanous-cells ${body}`);
}

/**
 * DESKTOP-BROWSER-SKEW — open the browser on whichever wire this desktop main speaks (browserOpenConsoleLines) · in a cell,
 * or the right side place (DESKTOP-TERMINAL-MODE-BROWSER-SIDE).
 */
function openBrowserLine(mainSpeaksCells: boolean, host: BrowserOpenHost = 'cell', main: BrowserOpenMain = {}): void {
  // eslint-disable-next-line no-console -- the console is the wire to the desktop main process
  for (const line of browserOpenConsoleLines(mainSpeaksCells, host, main)) console.info(line);
}

function sessionStore(): Storage | null {
  try { return window.sessionStorage; } catch { return null; }
}

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}
function currentProjectId(): string | null {
  try { return new URLSearchParams(window.location.search).get('project')?.trim() || null; } catch { return null; }
}

type TerminalComponent = (props: { sessionId: string; terminalId: string; cwd?: string; startLine?: string }) => ReactNode;

export interface CellShellProps {
  /** The chat (the page's ChatPanel). */
  readonly children: ReactNode;
  readonly desktopSpaces?: boolean;
  readonly navigation?: (mode: DesktopSpace) => ReactNode;
  /** Tests pass their own terminal. */
  readonly Terminal?: TerminalComponent;
}

export function CellShell({ children, Terminal: TerminalProp, desktopSpaces = false, navigation }: CellShellProps) {
  const Terminal = (TerminalProp ?? XtermView) as TerminalComponent;
  const policy = cellLayoutPolicy();
  const launcherPolicy = terminalLaunchers();
  const { client, sessionId } = useDaemon();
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
  const stepFull = useCallback((event: BrowserFullEvent) => {
    // Every rail request that will open the browser gets its own id (a second click before the first answer too · r8).
    if (event.kind === 'rail' && !event.docked) fullAsked.current = addFullRequest(fullAsked.current, fullRequestId(fullNonce.current, ++fullGen.current));
    const next = browserFullStep(fullRef.current, event);
    if (next === fullRef.current) return;
    if (next.on !== fullRef.current.on) debugLog('desktop.browser.full', { on: next.on, via: event.kind, space: spaceRef.current });
    fullRef.current = next;
    setFull(next);
  }, []);
  const browserFull = desktopSpaces && full.on;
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
      setNotice(`Switched to Terminal because you asked for ${action.count} terminals`);
    }
  }, [applyMode]);
  useEffect(() => {
    if (!desktopSpaces) return;
    window.dispatchEvent(new window.CustomEvent(DESKTOP_MODE_EVENT, { detail: space }));
  }, [desktopSpaces, space]);

  const stateRef = useRef(state);
  stateRef.current = state;
  const [projectId, setProjectId] = useState<string | null>(null);
  const [launchers, setLaunchers] = useState<DesktopTerminalLauncherStatus[]>(() => unknownLauncherStatuses(launcherPolicy));
  const [lastLauncher, setLastLauncher] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [folderReady, setFolderReady] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0, windowW: 0 });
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
  }, [desktopSpaces]);
  const sides = sidesByMode?.[space] ?? BOTH_SIDES_SHOWN;
  const sidesRef = useRef(sidesByMode);
  sidesRef.current = sidesByMode;
  const flipSide = useCallback((side: DesktopSide, shown?: boolean) => {
    const mode = spaceRef.current;
    const all = sidesRef.current ?? { chat: BOTH_SIDES_SHOWN, terminal: BOTH_SIDES_SHOWN };
    const next = applyDesktopSide(all[mode], shown === undefined ? { side } : { side, shown });
    if (next === all[mode]) return;
    saveDesktopSides(storage(), mode, next);
    debugLog('desktop.side.toggle', { mode, side, shown: next[side], left: next.left, right: next.right });
    const nextAll = { ...all, [mode]: next };
    sidesRef.current = nextAll;
    setSidesByMode(nextAll);
  }, []);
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
  // The page goes away: the side panel takes its own place again.
  useEffect(() => () => { if (panelSent.current && panelSent.current !== 'reset') console.info(`${DESKTOP_MODE_PANEL_LINE} reset`); }, []);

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

  useEffect(() => { try { setLastLauncher(storage()?.getItem(LAST_LAUNCHER_KEY) ?? null); } catch { /* no memory */ } }, []);

  useEffect(() => {
    let live = true;
    void client.fetchJson<{ launchers?: DesktopTerminalLauncherStatus[] }>(DESKTOP_TERMINAL_LAUNCHERS_PATH).then((body) => {
      if (live && Array.isArray(body.launchers) && body.launchers.length > 0) setLaunchers(body.launchers);
    }).catch((e: unknown) => debugLog('desktop.cells.launchers-error', { reason: String(e) }));
    return () => { live = false; };
  }, [client]);

  // DESKTOP-STATUS-VOCAB — what each terminal cell's pane is doing (the Overview's reading: running · idle · needs you ·
  // done), read while the page is visible and it has a terminal cell, at the Overview's own pace. A cell waiting for the
  // person (a trust menu, a setup question, an approval) turns ⚠ and floats to the top of the strip.
  const hasTerminal = terminalMode && !!state?.cells.some((c) => c.kind === 'terminal' && c.launcher);
  useEffect(() => {
    if (!hasTerminal) return;
    let live = true;
    // One read at a time (a slow answer can never land after a newer one), and a pane the answer leaves out keeps its word.
    const tick = serialPoll(
      () => client.fetchJson<{ panes?: Array<{ terminalId?: unknown; state?: unknown; reason?: unknown; tail?: unknown }> }>(DESKTOP_OVERVIEW_PATH),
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
  const newTerminal = useCallback((picked?: string): void => {
    if (!picked) { addTerminals(1); return; }
    const startNow = pickedLauncherToStart(picked, launchers);
    const s = stateRef.current;
    if (!s) return;
    const id = mint('terminal');
    const next = openCell(s, { id, kind: 'terminal', terminalId: newSplitTerminalId(Date.now(), Math.random()), launcher: startNow }, policy);
    if (startNow && next !== s) { setLastLauncher(startNow); try { storage()?.setItem(LAST_LAUNCHER_KEY, startNow); } catch { /* the pick still applies */ } }
    debugLog('desktop.cells.new', { kind: 'terminal', cells: next.cells.length, refused: next === s, launcher: startNow });
    commit(next);
  }, [addTerminals, commit, launchers, policy]);
  const split = useCallback(() => {
    if (desktopSpaces && spaceRef.current === 'chat') changeMode({ kind: 'split' });
    newTerminal();
  }, [changeMode, desktopSpaces, newTerminal]);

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
    if (cell.kind === 'terminal' && cell.launcher && cell.terminalId) destroy(cell.terminalId);
    debugLog('desktop.cells.close', { kind: cell.kind, cells: s.cells.length - 1 });
    commit(closeCell(s, id));
  }, [commit, destroy]);

  const focus = useCallback((id: string): void => {
    const s = stateRef.current;
    if (s) commit(focusCell(s, id));
  }, [commit]);

  const pick = useCallback((id: string, launcherId: string): void => {
    const s = stateRef.current;
    if (!s || !launchers.find((l) => l.id === launcherId)?.installed) return;
    const next = { ...s, cells: s.cells.map((c) => (c.id === id ? { ...c, launcher: launcherId } : c)) };
    setLastLauncher(launcherId);
    try { storage()?.setItem(LAST_LAUNCHER_KEY, launcherId); } catch { /* the pick still applies */ }
    debugLog('desktop.split.agent', { agent: launcherId, cells: next.cells.length });
    commit(focusCell(next, id));
  }, [commit, launchers]);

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
      if (action.kind === 'split') { if (!event.repeat) split(); }
      else if (action.kind === 'new') newTerminal();
      else if (action.kind === 'close') { if (s.focus) close(s.focus); }
      else if (action.kind === 'grid') commit(toggleGrid(s));
      else {
        const order = layoutRef.current ? cellOrder(layoutRef.current) : s.cells.map((c) => c.id);
        const at = order.indexOf(s.focus ?? '');
        const step = action.direction === 'left' || action.direction === 'up' ? -1 : 1;
        const target = order[(at + step + order.length) % order.length];
        if (target) focus(target);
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
    () => ((terminalMode || browserFull) && state && box.w > 0 ? cellLayout(policy,
      browserFull ? browserFullState(state) : desktopSpaces ? { ...state, cells: desktopSpaceCells('terminal', state.cells) } : state,
      box.w, box.h, { sidebar: false, windowWidth: box.windowW || box.w }) : null),
    [policy, state, box, terminalMode, desktopSpaces, browserFull],
  );
  layoutRef.current = layout;
  // DESKTOP-BROWSER-AS-CELL — the desktop main's browser and Files views are cells. Say hello once the cells are drawn (main
  // then gives the app view the whole window), fold main's reports into the cells, and tell main where those cells are.
  const [nativeTitle, setNativeTitle] = useState('');
  // DESKTOP-BROWSER-SKEW — does this desktop main speak the cells wire? (an older desktop app never answers the hello)
  const mainSpeaksCells = useRef(false);
  /** DESKTOP-TERMINAL-MODE-BROWSER-SIDE — what main last said: it reads «open browser side» · its cell hosts the browser. */
  const mainSide = useRef<{ opensSide: boolean; browserInCell: boolean }>({ opensSide: false, browserInCell: false });
  const [speaksCells, setSpeaksCells] = useState(false);
  const loaded = state !== null;
  // A layout effect declared before the hello's: the listener is up before «hello» goes out, so main's first answer to it
  // (dedup'd on main's side — never resent) cannot land before anyone listens.
  useLayoutEffect(() => {
    if (!loaded) return;
    const onNative = (event: Event): void => {
      // DESKTOP-BROWSER-SKEW — main answered on the cells wire (it always does right after «hello»).
      if (!mainSpeaksCells.current) { mainSpeaksCells.current = true; setSpeaksCells(true); debugLog('desktop.cells.wire', { speaks: true }); }
      const native = parseNativeCellsState((event as CustomEvent).detail);
      if (native) {
        mainSide.current = {
          opensSide: ((event as CustomEvent).detail as { opensSide?: unknown }).opensSide === true,
          browserInCell: native.browser.open || native.browser.poppedOut,
        };
      }
      const s = stateRef.current;
      if (!native || !s) return;
      setNativeTitle(native.browser.title ?? '');
      stepFull({ kind: 'native', browserOpen: native.browser.open, poppedOut: native.browser.poppedOut });
      let next = reconcileNativeCells(s, native, policy, CHAT_CELL_ID);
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
  const railAwaiting = useRef(false);
  const railCheck = useRef(true);
  // The rail's event alone is enough on this page (a window without session storage still gets its browser).
  const railForced = useRef(false);
  useEffect(() => {
    const onRail = (): void => {
      railCheck.current = true; railForced.current = true;
      if (desktopSpaces) stepFull({ kind: 'rail', docked: browserDocked(stateRef.current) });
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
      // No cell area drawn (chat mode): once main is in cell mode, its views have no cell to cover.
      const none = JSON.stringify({ browser: null, files: null });
      if (helloSent.current && nativeSent.current !== none) { nativeSent.current = none; nativeLine(`rects ${none}`); }
      // DESKTOP-BROWSER-FULL — the rail asked for the browser (a click on another screen leaves the request): the browser
      // fills the window over the current mode (the request stays pending and is taken once the browser box is drawn).
      if (desktopSpaces && railCheck.current
        && (railForced.current || sessionStore()?.getItem(BROWSER_RAIL_REQUEST_KEY) === 'open')) {
        stepFull({ kind: 'rail', docked: browserDocked(stateRef.current) });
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
        if (desktopSpaces) stepFull({ kind: 'rail', docked: browserDocked(stateRef.current) });
        const step = railBrowserRequest(s);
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

  // DESKTOP-TERMINAL-MODE-BROWSER-SIDE — Terminal mode's «Browser» opens on the right side (graphs/policies/desktop-layout.yaml
  // modes.terminal.browser_host): the centre cells stay as they are; «Open as cell» is the explicit way into the centre.
  const browserHost: BrowserOpenHost = desktopSpaces && terminalMode ? terminalBrowserHost() : 'cell';
  const openBrowser = (host: BrowserOpenHost): void => {
    debugLog('desktop.cells.browser-button', { wire: mainSpeaksCells.current ? 'cells' : 'old-desktop', host, opensSide: mainSide.current.opensSide });
    openBrowserLine(mainSpeaksCells.current, host, mainSide.current);
  };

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
  const writeCell = useCallback(async (terminalId: string, data: string): Promise<void> => {
    if (!sessionId) throw new Error('no conversation');
    await client.connectAcp({ sessionId }).send('terminal/input', { sessionId, terminalId, data, peerId: getPeerId() });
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

  if (!state && !desktopSpaces) return <div className="relative h-full min-h-0 min-w-0">{children}</div>;
  const dualLeft = layout?.slots.find((slot) => slot.role === 'dual-left') ?? null;
  const chatOpen = state?.cells.some((c) => c.id === CHAT_CELL_ID);
  const atLimit = !!state && state.cells.length >= policy.cells.maxCells;
  // The browser cell's header carries its page title (a folded strip row shows only the header).
  const label = (cell: CellSpec): string => (cell.kind === 'browser' && nativeTitle ? `Browser · ${nativeTitle}` : cellLabel(cell, (id) => launcherLabel(launchers, id)));

  const renderBody = (cell: CellSpec): ReactNode => {
    if (cell.kind === 'chat') return children;
    if (cell.kind === 'terminal') {
      if (!cell.terminalId) return null;
      if (cell.launcher === null || cell.launcher === undefined) {
        return <LauncherPicker launchers={launchers} defaultId={defaultLauncher(launchers, lastLauncher)} autoFocus={state?.focus === cell.id} onPick={(id) => pick(cell.id, id)} />;
      }
      if (!folderReady || !sessionId) return null;
      const launcherStatus = launchers.find((launcher) => launcher.id === cell.launcher);
      if (launcherStatus?.blockedReason) return <p role="status" className="p-3 text-xs">{launcherStatus.blockedReason}</p>;
      if (cell.launcher === 'agy' && launcherStatus?.resolvedPath === undefined) return null;
      const startLine = launcherStartLine(launcherPolicy, cell.launcher, launchers);
      return <Terminal key={cell.terminalId} sessionId={sessionId} terminalId={cell.terminalId} {...(folder ? { cwd: folder } : {})} {...(startLine ? { startLine } : {})} />;
    }
    if (cell.kind === 'app' && cell.app) return <AppCellFrame app={cell.app} />;
    if (cell.kind === 'canvas') return <CanvasCell />;
    if (cell.kind !== 'browser' && cell.kind !== 'files') return null;
    // The desktop's own view covers this box (main places it from the «rects» line); in the strip the view steps away and
    // the box says what is there.
    const placed = !!layout?.slots.some((slot) => slot.id === cell.id);
    return (
      <div data-cell-native={cell.kind} data-cell-native-placed={placed ? 'true' : undefined} className="flex h-full w-full items-center justify-center bg-muted/20 px-2 text-center text-xs text-muted-foreground">
        {cell.kind === 'browser' ? (nativeTitle || (browserFull ? 'New tab' : 'Browser')) : 'Files'}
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
  const areaCells = fullBrowser ? [...displayCells.filter((c) => c.id !== BROWSER_CELL_ID), fullBrowser] : terminalMode ? displayCells : [];
  const center = (
      <div ref={areaRef} data-cells={cells.length} data-cells-view={layout?.view ?? 'focus'} data-cells-strip={layout?.stripAs ?? 'none'} className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {terminalMode && !browserFull && appRefused && <p role="alert" data-elanous-app-refused className="absolute left-1/2 top-2 z-30 -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-1.5 text-xs shadow">
          No room for {appRefused} — close a cell, then run it again from Apps. <button type="button" className="ml-2 underline" onClick={() => setAppRefused(null)}>Dismiss</button></p>}
        <CellArea cells={areaCells} focusId={fullBrowser ? BROWSER_CELL_ID : state?.focus ?? null} layout={layout} policy={policy} box={box} label={label} renderBody={renderBody} onFocus={focus} onClose={close} onSplit={desktopSpaces ? split : undefined}
          status={(cell) => (cell.terminalId ? cellStatusView(statuses.get(cell.terminalId)) : null)} />
        {state && layout?.stripAs === 'column' && layout.strip && layout.view === 'focus' && (
          <div role="separator" aria-orientation="vertical" aria-label="Resize the focus cell" onPointerDown={onDividerDown}
            onDoubleClick={() => commit(setCellSizes({ ...state, sizes: { ...state.sizes, focusRatio: null } }, policy, {}))}
            style={{ position: 'absolute', left: layout.strip.x - 3, top: 0, width: 6, height: layout.strip.h }}
            className="z-10 cursor-col-resize hover:bg-primary/40" />
        )}
        {state && dualLeft && (
          <div role="separator" aria-orientation="vertical" aria-label="Resize the browser beside its driver" onPointerDown={onDualDown}
            onDoubleClick={() => commit({ ...state, sizes: { ...state.sizes, driverRatio: null } })}
            style={{ position: 'absolute', left: dualLeft.x + dualLeft.w - 3, top: dualLeft.y, width: 6, height: dualLeft.h }}
            className="z-10 cursor-col-resize hover:bg-primary/40" />
        )}
        {/* The cell buttons sit on the strip (a native browser view in the focus slot would cover the centre's corner). */}
        {terminalMode && !browserFull && <div className="absolute bottom-2 z-20 flex flex-wrap items-center justify-end gap-1"
          style={layout?.stripAs === 'column' && layout.strip ? { left: layout.strip.x + 4, right: 8 } : { right: 8 }}>
          {!desktopSpaces && !chatOpen && (
            <button type="button" onClick={openChat} title="Show the chat" aria-label="Show the chat"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" /> Chat
            </button>
          )}
          {/* DESKTOP-TERMINAL-MODE-BROWSER-SIDE — with the side host the button also shows while the browser is a docked cell:
              it moves that same browser to the right side (the other cells keep their places). */}
          {state && (browserHost === 'side' || !state.cells.some((c) => c.id === BROWSER_CELL_ID && !c.poppedOut)) && (
            <button type="button" data-el="desktop.cells.browser" data-browser-host={browserHost} onClick={() => { fullAsked.current = null; openBrowser(browserHost); }} title={browserHost === 'side' ? 'Open the browser on the right side (⌘⇧B)' : 'Open the browser (⌘⇧B)'} aria-label="Open the browser"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" /> Browser
            </button>
          )}
          {state && browserHost === 'side' && !state.cells.some((c) => c.id === BROWSER_CELL_ID && !c.poppedOut) && (
            <button type="button" data-el="desktop.cells.browser-as-cell" onClick={() => { fullAsked.current = null; openBrowser('cell'); }} title="Open the browser as a cell in the centre" aria-label="Open the browser as a cell"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" /> Open as cell
            </button>
          )}
          {state && speaksCells && !state.cells.some((c) => c.id === FILES_CELL_ID) && (
            <button type="button" onClick={() => nativeLine('open files')} title="Open the files as a cell (⌘⇧E)" aria-label="Open the files"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
              <FolderTree className="h-3.5 w-3.5" aria-hidden="true" /> Files
            </button>
          )}
          {state && !state.cells.some((c) => c.id === CANVAS_CELL_ID) && (
            <button type="button" disabled={atLimit} onClick={openCanvas} title={`Open the ${workflowText('workflow.brand')} canvas as a cell`} aria-label={`Open the ${workflowText('workflow.brand')} canvas`}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground disabled:opacity-40">
              <Network className="h-3.5 w-3.5" aria-hidden="true" /> {workflowText('workflow.brand')}
            </button>
          )}
          <button type="button" disabled={atLimit} onClick={() => newTerminal()} title={atLimit ? `At most ${policy.cells.maxCells} cells` : 'New terminal cell (⌘T)'} aria-label="New terminal cell"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground disabled:opacity-40">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Terminal
          </button>
          {state && displayCells.length > 1 && (
            <button type="button" aria-pressed={state.view === 'grid'} onClick={() => commit(toggleGrid(state))} title="See all cells at once (⌘⇧G)" aria-label="Grid of all cells"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background/90 shadow-sm hover:bg-muted ${state.view === 'grid' ? 'text-foreground' : 'text-muted-foreground'}`}>
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
          )}
        </div>}
      </div>
  );
  if (!desktopSpaces) return <div className="flex h-full min-h-0 min-w-0 flex-col">{center}</div>;

  const grid = desktopSidesGrid(space, sides, desktopSpacePolicy);
  const sideButton = (side: DesktopSide) => {
    const shown = sides[side];
    const Icon = side === 'left' ? (shown ? PanelLeftClose : PanelLeftOpen) : (shown ? PanelRightClose : PanelRightOpen);
    const name = `${shown ? 'Hide' : 'Show'} the ${side} side`;
    return (
      <button type="button" data-el={`desktop.side.${side}.toggle`} aria-pressed={!shown} aria-label={name} title={name} onClick={() => flipSide(side)}
        className={`${side === 'right' && terminalMode ? 'ml-auto ' : ''}inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground`}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    );
  };
  return (
    <div data-desktop-space={space} data-desktop-full={browserFull ? 'browser' : undefined} className="flex h-full min-h-0 min-w-0 flex-col">
      {browserFull ? (
        // DESKTOP-BROWSER-FULL — the browser fills the window; one line to go back to the mode underneath (it and its cells
        // are kept as they were). The left rail's Chat · Terminal also go back.
        <div data-el="desktop.browser-full.bar" className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-sm">
          <button type="button" data-el="desktop.browser-full.back" onClick={() => changeMode({ kind: 'select', mode: space })}
            className="rounded px-2 py-0.5 hover:bg-muted">← Back to {terminalMode ? 'Terminal' : 'Chat'}</button>
          <span data-el="desktop.browser-full.title" className="truncate text-muted-foreground">{nativeTitle || 'New tab'}</span>
        </div>
      ) : (
      <div role="group" aria-label="Desktop mode" className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        {navigation && sideButton('left')}
        <button type="button" aria-pressed={!terminalMode} title={desktopSpacePolicy.toggleKey} onClick={() => changeMode({ kind: 'select', mode: 'chat' })}
          className="rounded px-3 py-1 text-sm hover:bg-muted aria-pressed:bg-muted aria-pressed:font-semibold">Chat</button>
        <button type="button" aria-pressed={terminalMode} title={desktopSpacePolicy.toggleKey} onClick={() => changeMode({ kind: 'select', mode: 'terminal' })}
          className="rounded px-3 py-1 text-sm hover:bg-muted aria-pressed:bg-muted aria-pressed:font-semibold">Terminal</button>
        {!terminalMode && <details className="relative ml-auto">
          <summary aria-label="Chat cell options" className="cursor-pointer list-none rounded px-2 hover:bg-muted">⋯</summary>
          <button type="button" className="absolute right-0 z-30 rounded border bg-popover px-3 py-1 shadow" onClick={split}>Split</button>
        </details>}
        {sideButton('right')}
      </div>
      )}
      {notice && !browserFull && <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-sm">
        <span role="status">{notice} ·</span>
        <button type="button" className="underline" onClick={() => changeMode({ kind: 'back' })}>Back to chat</button>
      </div>}
      <div className="flex min-h-0 flex-1">
        {navigation && !browserFull && <aside data-el="side.left" data-side-shown={sides.left ? 'true' : 'false'} data-desktop-list={view.leftList} style={{ width: policy.sidebar.widthPx }}
          className={`hidden min-h-0 shrink-0 border-r border-border ${sides.left ? 'md:block' : ''}`}>{navigation(space)}</aside>}
        <div className="grid min-h-0 min-w-0 flex-1 motion-safe:transition-[grid-template-columns,grid-template-rows] motion-reduce:transition-none"
          style={{
            gridTemplateColumns: browserFull ? '100% 0%' : grid.columns,
            gridTemplateRows: browserFull ? '100% 0%' : grid.rows,
            transitionDuration: `${desktopSpacePolicy.transitionMs}ms`,
          }}>
          <div hidden={!terminalMode && !browserFull} className="col-start-1 row-span-2 row-start-1 min-h-0 min-w-0 overflow-hidden">
            <div className="relative flex h-full min-h-0 flex-col">
              {center}
              {!browserFull && displayCells.length === 0 && <p className="pointer-events-none absolute inset-0 grid place-content-center text-sm text-muted-foreground">Choose a session or open a terminal</p>}
            </div>
          </div>
          <section hidden={browserFull || (terminalMode && !grid.rightColumn)} data-el={terminalMode ? 'side.right' : undefined} aria-label="Conversation" data-chat-placement={view.chatPlacement} data-chat-view={chatView} data-conversation-id={sessionId}
            className="relative col-start-2 row-start-1 flex min-h-0 min-w-0 flex-col overflow-hidden">
            <ConductorBar view={chatView} context={conductor} emptyNote={conductorPolicy().emptyNote} write={writeCell} onFocus={focus} onNote={conductorNote} />
            <div className="relative min-h-0 flex-1"><ConductorTurnContext.Provider value={readTurnMeta}>{children}</ConductorTurnContext.Provider></div>
            {!terminalMode && focusedApp && <div className="absolute inset-0 flex flex-col bg-background">
              <button type="button" className="self-end px-3 py-1 text-sm" onClick={() => close(focusedApp.id)}>Close {label(focusedApp)}</button>
              <div className="relative min-h-0 flex-1">{renderBody(focusedApp)}</div>
            </div>}
          </section>
          <div ref={rightPanelRef} hidden={!grid.rightColumn || browserFull} aria-hidden="true" className="col-start-2 row-start-2 min-h-0 min-w-0" />
        </div>
      </div>
    </div>
  );
}

export interface CellAreaProps {
  readonly cells: readonly CellSpec[];
  readonly chatSpace?: boolean;
  readonly focusId: string | null;
  readonly layout: CellLayout | null;
  readonly policy: DesktopCellLayoutPolicy;
  /** The centre's size (px) — the stand-in for the focus slot before the first layout. */
  readonly box: { readonly w: number; readonly h: number };
  readonly label: (cell: CellSpec) => string;
  readonly renderBody: (cell: CellSpec) => ReactNode;
  readonly onFocus: (id: string) => void;
  readonly onClose: (id: string) => void;
  readonly onSplit?: (() => void) | undefined;
  /** The cell's status word (terminal cells; null = not read yet / not a terminal). */
  readonly status?: (cell: CellSpec) => CellStatusView | null;
}

/**
 * The cells, each placed absolutely from the layout under the same key in every role (focus · dual · grid · strip mini ·
 * strip row · tab · absent), so a move never remounts what runs inside. A strip cell is drawn at the focus slot's size,
 * scaled down, its bottom (the latest lines) in view; a click on it gives it the focus.
 */
export function CellArea({ cells, chatSpace = false, focusId, layout, policy, box, label, renderBody, onFocus, onClose, onSplit, status }: CellAreaProps) {
  const slotById = new Map((layout?.slots ?? []).map((s) => [s.id, s]));
  const stripById = new Map((layout ? stripItemRects(policy, layout) : []).map((s) => [s.id, s]));
  const focusSlot = layout?.slots.find((s) => s.role === 'focus' || s.role === 'dual-right') ?? null;
  const full = { w: focusSlot?.w ?? box.w, h: focusSlot?.h ?? box.h };
  // A cell's header = one strip row: a folded cell shows exactly its header.
  const header = policy.strip.rowHeightPx;
  return (
    <>
      {cells.map((cell) => {
        const slot = slotById.get(cell.id);
        const item = stripById.get(cell.id);
        const rect: CellRect | null = slot ?? item ?? null;
        const focused = focusId === cell.id;
        const scaled = !slot && !!item; // strip: the cell at the focus slot's size, scaled down, its bottom in view
        const bodyH = rect ? Math.max(0, rect.h - header) : 0;
        const scale = scaled && full.w > 0 ? rect!.w / full.w : 1;
        return (
          <section
            key={cell.id}
            aria-label={`${label(cell)} cell`}
            data-cell={cell.id}
            data-cell-kind={cell.kind}
            data-cell-session={cell.terminalId}
            data-cell-role={slot ? slot.role : item ? `strip-${item.mode}` : 'absent'}
            data-cell-focused={focused ? 'true' : undefined}
            data-cell-attention={cell.attention ? 'true' : undefined}
            onPointerDownCapture={() => { if (!focused && slot) onFocus(cell.id); }}
            onClick={scaled ? () => onFocus(cell.id) : undefined}
            style={chatSpace ? { position: 'absolute', inset: 0 } : rect ? { position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h } : { position: 'absolute', left: 0, top: 0, width: full.w, height: full.h, visibility: 'hidden', pointerEvents: 'none' }}
            className={`flex min-h-0 min-w-0 flex-col ${chatSpace ? '' : 'p-0.5'}`}
          >
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${chatSpace ? '' : 'rounded-sm border'} ${focused ? 'border-primary/70' : cell.attention ? 'border-amber-500' : 'border-border'}`}>
              <div
                hidden={chatSpace}
                className={`shrink-0 ${chatSpace ? 'hidden' : 'flex'} items-center gap-1.5 border-b border-border px-2 text-xs ${cell.attention ? "bg-amber-500/15" : "bg-muted/40"}`}
                style={{ height: header - 2 }}
                onClick={scaled ? () => onFocus(cell.id) : undefined}
                role={scaled ? 'button' : undefined}
                title={scaled ? `Show ${label(cell)}` : undefined}
              >
                {cell.kind === 'chat' ? <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'browser' ? <Globe className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : cell.kind === 'files' ? <FolderTree className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  : <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />}
                {cell.attention && <span aria-label="Needs you" data-cell-needs-you className="shrink-0 font-semibold text-amber-600">⚠</span>}
                <span className="truncate font-medium text-foreground">{label(cell)}</span>
                {(() => {
                  const view = status?.(cell);
                  if (!view) return null;
                  return (
                    <span data-cell-status={view.dot} title={view.reason ? `${view.label} · ${view.reason}` : view.label} className="flex shrink-0 items-center gap-1 text-muted-foreground">
                      <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[view.dot] }} />
                      {view.label}
                    </span>
                  );
                })()}
                <span className="flex-1" />
                {!scaled && cell.kind === 'browser' && (
                  <button type="button" onClick={(e) => { e.stopPropagation(); nativeLine('popout'); }} title="Pop the browser out into its own window (⇧⌘O)" aria-label="Pop out"
                    className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                )}
                {!scaled && onSplit && (
                  <details className="relative" onClick={(event) => event.stopPropagation()}>
                    <summary aria-label="Cell options" className="cursor-pointer list-none px-1">⋯</summary>
                    <button type="button" className="absolute right-0 z-20 rounded border bg-popover px-2 py-1" onClick={(event) => {
                      event.currentTarget.closest('details')?.removeAttribute('open');
                      onSplit();
                    }}>Split</button>
                  </details>
                )}
                {!scaled && (
                  <button type="button" onClick={(e) => { e.stopPropagation(); onClose(cell.id); }} title={cell.kind === 'chat' ? 'Close the chat cell (the conversation stays)' : 'Close cell (⌘W)'} aria-label="Close cell"
                    className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="relative min-h-0 flex-1 overflow-hidden" style={rect ? { height: bodyH } : undefined}>
                {/* One wrapper, same place in the tree in every role: only its style changes, so nothing remounts. */}
                <div
                  aria-hidden={scaled ? 'true' : undefined}
                  style={scaled
                    ? { position: 'absolute', left: 0, bottom: 0, width: full.w, height: Math.max(0, full.h - header), transform: `scale(${scale})`, transformOrigin: 'bottom left', pointerEvents: 'none' }
                    : { position: 'absolute', inset: 0 }}
                >
                  {renderBody(cell)}
                </div>
              </div>
            </div>
          </section>
        );
      })}
    </>
  );
}

const personalSpacePack = typeof personalSpaceYaml === 'string' ? parseYaml(personalSpaceYaml) : personalSpaceYaml;
const { public_domain: appDomain, app_separator: appSeparator, handle_min: handleMin, handle_max: handleMax } = personalSpacePack.space;
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function hostedAppOrigin(entry: string, shellOrigin: string): boolean {
  try {
    const url = new URL(entry);
    const suffix = `.${appDomain}`;
    if (url.protocol !== 'https:' || url.port || url.username || url.password
      || url.origin === shellOrigin || !url.hostname.endsWith(suffix)) return false;
    const parts = url.hostname.slice(0, -suffix.length).split(appSeparator);
    const [app, handle] = parts;
    return parts.length === 2 && !!app && !!handle && dnsLabel.test(app) && dnsLabel.test(handle)
      && handle.length >= handleMin && handle.length <= handleMax;
  } catch {
    return false;
  }
}

/** A previous service worker can serve shell HTML cached before it had frame protection. */
function useBrowserAppFrameGuard(): boolean {
  const [guardedBy, setGuardedBy] = useState<ServiceWorker | null>();
  useEffect(() => {
    if (!window.isSecureContext || !document.querySelector('meta[name="elanous-app-frame-guard"]')) return;
    const workers = navigator.serviceWorker;
    let probe: MessagePort | undefined;
    const check = () => {
      probe?.close();
      const controller = workers?.controller ?? null;
      setGuardedBy(controller ? undefined : null);
      if (!controller) return;
      const channel = new MessageChannel();
      probe = channel.port1;
      probe.onmessage = ({ data }) => {
        if (workers.controller === controller && data === 'elanous-app-frame-guard') setGuardedBy(controller);
        channel.port1.close();
      };
      controller.postMessage('elanous-app-frame-guard', [channel.port2]);
    };
    check();
    workers?.addEventListener('controllerchange', check);
    return () => {
      probe?.close();
      workers?.removeEventListener('controllerchange', check);
    };
  }, []);
  return guardedBy !== undefined && guardedBy === (navigator.serviceWorker?.controller ?? null);
}

/** The app cell delegates consented devices only, under the desktop or browser navigation guard. */
function AppCellFrame({ app }: { app: NonNullable<CellSpec['app']> }) {
  const browserGuarded = useBrowserAppFrameGuard();
  const desktopGuarded = typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent ?? '');
  const shellOrigin = typeof window !== 'undefined' ? window.location.origin : null;
  const guarded = desktopGuarded || (browserGuarded && shellOrigin !== null && hostedAppOrigin(app.entry, shellOrigin));
  if (!guarded) {
    return <div data-elanous-app-cell={app.id} data-elanous-app-outside className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm">
      <p className="text-muted-foreground">In a browser, {app.name} opens in its own tab.</p>
      <a href={app.entry} target="_blank" rel="noopener noreferrer" className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground">Open {app.name}</a>
    </div>;
  }
  return <iframe src={app.entry} title={app.name} name={appFrameName(app.id)} data-elanous-app-cell={app.id}
    sandbox={appFrameSandbox(app.entry, shellOrigin, guarded)}
    allow={appFrameAllow(app.allow)}
    referrerPolicy="no-referrer" className="h-full w-full border-0 bg-background" />;
}
