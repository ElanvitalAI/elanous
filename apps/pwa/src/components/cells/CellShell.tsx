'use client';

// DESKTOP-CHAT-AS-CELL (대표 12-06 12:5x · DESKTOP-SHELL-REDESIGN §4e ②) — the desktop window's centre as cells: the chat is
// a cell like every terminal (claude · codex · agy · eln · shell). One focus cell + a strip of the others (mini previews),
// a tab bar on narrow windows, ⌘⇧G grid. Placement = src/maturity/desktop-cell-layout.ts `cellLayout` over
// graphs/policies/desktop-layout.yaml; every cell is placed absolutely from its rectangle and keeps the same React key, so
// moving between the focus slot, the strip and the grid never remounts a running terminal or the chat. A mini shows the
// cell at the focus slot's size, scaled down and anchored at its bottom (its latest lines): the PTY keeps its size.
// The memory moves over from the old «chat ⊕ terminal split» on first load (lib/cell-layout.ts `loadCellState`).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { LayoutGrid, MessageSquare, Plus, SquareTerminal, X } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { LauncherPicker, launcherLabel } from '@/components/terminal/TerminalPaneGrid';
import { XtermViewLazy as XtermView } from '@/components/terminal/XtermView.lazy';
import { debugLog } from '@/lib/debug';
import {
  CENTER_TERMINAL_EVENT,
  centerTerminalPolicy,
  loadCenterTerminalState,
  parseCenterTerminalAction,
  isCenterTerminalToggleKey,
} from '@/lib/center-terminal-split';
import { newSplitTerminalId } from '@/components/terminal/pane-split-state';
import {
  defaultLauncher,
  LAST_LAUNCHER_KEY,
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

const mint = (kind: CellKind): string => mintCellId(kind, Date.now(), Math.random());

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
  /** Tests pass their own terminal. */
  readonly Terminal?: TerminalComponent;
}

export function CellShell({ children, Terminal: TerminalProp }: CellShellProps) {
  const Terminal = (TerminalProp ?? XtermView) as TerminalComponent;
  const policy = cellLayoutPolicy();
  const launcherPolicy = terminalLaunchers();
  const { client, sessionId } = useDaemon();
  const [state, setState] = useState<CellState | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [projectId, setProjectId] = useState<string | null>(null);
  const [launchers, setLaunchers] = useState<DesktopTerminalLauncherStatus[]>(() => unknownLauncherStatuses(launcherPolicy));
  const [lastLauncher, setLastLauncher] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [folderReady, setFolderReady] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0, windowW: 0 });
  const [statuses, setStatuses] = useState<ReadonlyMap<string, CellPaneStatus>>(new Map());
  /** An app asked to open with every cell taken and no app cell to give its place: said in one line (DESKTOP-APPS-FIND-RUN). */
  const [appRefused, setAppRefused] = useState<string | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);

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
      saveCellState(storage(), policy, id, loaded);
      setState(loaded);
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [policy, launcherPolicy]);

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
  const hasTerminal = !!state?.cells.some((c) => c.kind === 'terminal' && c.launcher);
  useEffect(() => {
    if (!hasTerminal) return;
    let live = true;
    // One read at a time (a slow answer can never land after a newer one), and a pane the answer leaves out keeps its word.
    const tick = serialPoll(
      () => client.fetchJson<{ panes?: Array<{ terminalId?: unknown; state?: unknown; reason?: unknown }> }>(DESKTOP_OVERVIEW_PATH),
      (body) => {
        if (!live) return;
        const read = cellPaneStatuses(body.panes);
        setStatuses((prev) => mergeCellPaneStatuses(prev, read));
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
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [state === null]);

  const commit = useCallback((next: CellState): void => {
    setState(next);
    stateRef.current = next;
    const project = currentProjectId();
    saveCellState(storage(), policy, project, next);
    // The sidebar lists the terminal cells as before (the pane memory it reads): keep it in step.
    savePaneLayout(storage(), launcherPolicy, project, paneLayoutFromCells(next));
    window.dispatchEvent(new CustomEvent(TERMINAL_PANES_CHANGED_EVENT, { detail: { projectId: project } }));
  }, [policy, launcherPolicy]);

  const destroy = useCallback((terminalId: string): void => {
    if (!sessionId) return;
    void client.connectAcp({ sessionId }).send('terminal/destroy', { sessionId, terminalId })
      .catch((e: unknown) => debugLog('desktop.cells.destroy-error', { terminalId, reason: String(e) }));
  }, [client, sessionId]);

  /** A new terminal cell: it asks what to run (the picker) and takes the focus. */
  const newTerminal = useCallback((): void => {
    const s = stateRef.current;
    if (!s) return;
    const id = mint('terminal');
    const next = openCell(s, { id, kind: 'terminal', terminalId: newSplitTerminalId(Date.now(), Math.random()), launcher: null }, policy);
    debugLog('desktop.cells.new', { kind: 'terminal', cells: next.cells.length, refused: next === s });
    commit(next);
  }, [commit, policy]);

  const openChat = useCallback((): void => {
    const s = stateRef.current;
    if (!s) return;
    commit(openCell(s, { id: CHAT_CELL_ID, kind: 'chat' }, policy));
  }, [commit, policy]);

  const close = useCallback((id: string): void => {
    const s = stateRef.current;
    const cell = s?.cells.find((c) => c.id === id);
    if (!s || !cell) return;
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
  // focus through the reading order · ⌘⇧G grid · Ctrl+` chat ⇄ terminal. The desktop main process and the sidebar send
  // the same as page events.
  const layoutRef = useRef<ReturnType<typeof cellLayout> | null>(null);
  useEffect(() => {
    const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
    const toTerminal = (): void => {
      const s = stateRef.current;
      if (!s) return;
      const focused = s.cells.find((c) => c.id === s.focus);
      if (focused?.kind === 'terminal') { if (s.cells.some((c) => c.id === CHAT_CELL_ID)) focus(CHAT_CELL_ID); else openChat(); return; }
      const terminal = s.cells.find((c) => c.kind === 'terminal');
      if (terminal) focus(terminal.id); else newTerminal();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (isCenterTerminalToggleKey(event, isMac)) { event.preventDefault(); toTerminal(); return; }
      const action = paneKeyAction(event, isMac);
      if (!action) return;
      const s = stateRef.current;
      if (!s) return;
      event.preventDefault();
      event.stopPropagation();
      if (action.kind === 'new' || action.kind === 'split') newTerminal();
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
      const s = stateRef.current;
      if (!action || !s) return;
      if (action === 'close') { for (const c of s.cells.filter((c) => c.kind === 'terminal')) close(c.id); return; }
      if (action === 'open') { const t = s.cells.find((c) => c.kind === 'terminal'); if (t) focus(t.id); else newTerminal(); return; }
      toTerminal();
    };
    const onPanes = (event: Event): void => {
      const command = parseTerminalPanesCommand((event as CustomEvent).detail);
      if (command?.action === 'new') newTerminal();
      else if (command?.action === 'focus') focus(command.paneId);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(CENTER_TERMINAL_EVENT, onCenter);
    window.addEventListener(TERMINAL_PANES_EVENT, onPanes);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(CENTER_TERMINAL_EVENT, onCenter);
      window.removeEventListener(TERMINAL_PANES_EVENT, onPanes);
    };
  }, [close, commit, focus, newTerminal, openChat]);

  const layout = useMemo(
    () => (state && box.w > 0 ? cellLayout(policy, state, box.w, box.h, { sidebar: false, windowWidth: box.windowW || box.w }) : null),
    [policy, state, box],
  );
  layoutRef.current = layout;
  const logLine = layout ? cellLayoutLogLine(layout) : '';
  useEffect(() => { if (logLine) debugLog('desktop.cells.layout', { line: logLine }); }, [logLine]);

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

  if (!state) return <div className="relative h-full min-h-0 min-w-0">{children}</div>;
  const chatOpen = state.cells.some((c) => c.id === CHAT_CELL_ID);
  const atLimit = state.cells.length >= policy.cells.maxCells;
  const label = (cell: CellSpec): string => cellLabel(cell, (id) => launcherLabel(launchers, id));

  const renderBody = (cell: CellSpec): ReactNode => {
    if (cell.kind === 'chat') return children;
    if (cell.kind === 'terminal') {
      if (!cell.terminalId) return null;
      if (cell.launcher === null || cell.launcher === undefined) {
        return <LauncherPicker launchers={launchers} defaultId={defaultLauncher(launchers, lastLauncher)} autoFocus={state.focus === cell.id} onPick={(id) => pick(cell.id, id)} />;
      }
      if (!folderReady || !sessionId) return null;
      const startLine = launcherStartLine(launcherPolicy, cell.launcher);
      return <Terminal key={cell.terminalId} sessionId={sessionId} terminalId={cell.terminalId} {...(folder ? { cwd: folder } : {})} {...(startLine ? { startLine } : {})} />;
    }
    if (cell.kind === 'app' && cell.app) return <AppCellFrame app={cell.app} />;
    return null; // browser · files cells arrive with DESKTOP-BROWSER-AS-CELL (§4e ④)
  };

  return (
    <div ref={areaRef} data-cells={state.cells.length} data-cells-view={layout?.view ?? 'focus'} data-cells-strip={layout?.stripAs ?? 'none'} className="relative h-full min-h-0 min-w-0 overflow-hidden">
      {appRefused && <p role="alert" data-elanous-app-refused className="absolute left-1/2 top-2 z-30 -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-1.5 text-xs shadow">
        No room for {appRefused} — close a cell, then run it again from Apps. <button type="button" className="ml-2 underline" onClick={() => setAppRefused(null)}>Dismiss</button></p>}
      <CellArea cells={chatOpen ? state.cells : [...state.cells, { id: CHAT_CELL_ID, kind: 'chat' }]} focusId={state.focus} layout={layout} policy={policy} box={box} label={label} renderBody={renderBody} onFocus={focus} onClose={close}
        status={(cell) => (cell.terminalId ? cellStatusView(statuses.get(cell.terminalId)) : null)} />
      {layout?.stripAs === 'column' && layout.strip && layout.view === 'focus' && (
        <div role="separator" aria-orientation="vertical" aria-label="Resize the focus cell" onPointerDown={onDividerDown}
          onDoubleClick={() => commit(setCellSizes({ ...state, sizes: { ...state.sizes, focusRatio: null } }, policy, {}))}
          style={{ position: 'absolute', left: layout.strip.x - 3, top: 0, width: 6, height: layout.strip.h }}
          className="z-10 cursor-col-resize hover:bg-primary/40" />
      )}
      <div className="absolute bottom-2 right-2 z-20 flex items-center gap-1">
        {!chatOpen && (
          <button type="button" onClick={openChat} title="Show the chat" aria-label="Show the chat"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground">
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" /> Chat
          </button>
        )}
        <button type="button" disabled={atLimit} onClick={newTerminal} title={atLimit ? `At most ${policy.cells.maxCells} cells` : 'New terminal cell (⌘T)'} aria-label="New terminal cell"
          className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground disabled:opacity-40">
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Terminal
        </button>
        {state.cells.length > 1 && (
          <button type="button" aria-pressed={state.view === 'grid'} onClick={() => commit(toggleGrid(state))} title="See all cells at once (⌘⇧G)" aria-label="Grid of all cells"
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background/90 shadow-sm hover:bg-muted ${state.view === 'grid' ? 'text-foreground' : 'text-muted-foreground'}`}>
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

export interface CellAreaProps {
  readonly cells: readonly CellSpec[];
  readonly focusId: string | null;
  readonly layout: CellLayout | null;
  readonly policy: DesktopCellLayoutPolicy;
  /** The centre's size (px) — the stand-in for the focus slot before the first layout. */
  readonly box: { readonly w: number; readonly h: number };
  readonly label: (cell: CellSpec) => string;
  readonly renderBody: (cell: CellSpec) => ReactNode;
  readonly onFocus: (id: string) => void;
  readonly onClose: (id: string) => void;
  /** The cell's status word (terminal cells; null = not read yet / not a terminal). */
  readonly status?: (cell: CellSpec) => CellStatusView | null;
}

/**
 * The cells, each placed absolutely from the layout under the same key in every role (focus · dual · grid · strip mini ·
 * strip row · tab · absent), so a move never remounts what runs inside. A strip cell is drawn at the focus slot's size,
 * scaled down, its bottom (the latest lines) in view; a click on it gives it the focus.
 */
export function CellArea({ cells, focusId, layout, policy, box, label, renderBody, onFocus, onClose, status }: CellAreaProps) {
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
            data-cell-role={slot ? slot.role : item ? `strip-${item.mode}` : 'absent'}
            data-cell-focused={focused ? 'true' : undefined}
            data-cell-attention={cell.attention ? 'true' : undefined}
            onPointerDownCapture={() => { if (!focused && slot) onFocus(cell.id); }}
            onClick={scaled ? () => onFocus(cell.id) : undefined}
            style={rect ? { position: 'absolute', left: rect.x, top: rect.y, width: rect.w, height: rect.h } : { position: 'absolute', left: 0, top: 0, width: full.w, height: full.h, visibility: 'hidden', pointerEvents: 'none' }}
            className="flex min-h-0 min-w-0 flex-col p-0.5"
          >
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm border ${focused ? 'border-primary/70' : cell.attention ? 'border-amber-500' : 'border-border'}`}>
              <div
                className={`flex shrink-0 items-center gap-1.5 border-b border-border px-2 text-xs ${cell.attention ? "bg-amber-500/15" : "bg-muted/40"}`}
                style={{ height: header - 2 }}
                onClick={scaled ? () => onFocus(cell.id) : undefined}
                role={scaled ? 'button' : undefined}
                title={scaled ? `Show ${label(cell)}` : undefined}
              >
                {cell.kind === 'chat' ? <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /> : <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />}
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

/**
 * An app cell: the app's own address in a sandboxed frame; camera / microphone only when the person allowed them. An app on
 * this page's own origin never gets `allow-same-origin` (with scripts it could reach the page and lift its own sandbox).
 */
function AppCellFrame({ app }: { app: NonNullable<CellSpec['app']> }) {
  // The desktop window guards sub-frame navigations and redirects (app-frame-guard.ts); a browser tab does not.
  const guarded = typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent ?? '');
  // A browser tab has no frame guard, and an app on an opaque origin cannot use the camera it was allowed: it opens in its own
  // browser tab instead (top level · its own origin · nothing to escape from).
  if (!guarded) {
    return <div data-elanous-app-cell={app.id} data-elanous-app-outside className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm">
      <p className="text-muted-foreground">In a browser, {app.name} opens in its own tab.</p>
      <a href={app.entry} target="_blank" rel="noopener noreferrer" className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground">Open {app.name}</a>
    </div>;
  }
  return <iframe src={app.entry} title={app.name} name={appFrameName(app.id)} data-elanous-app-cell={app.id}
    sandbox={appFrameSandbox(app.entry, typeof window !== 'undefined' ? window.location.origin : null, guarded)}
    allow={appFrameAllow(app.allow)}
    referrerPolicy="no-referrer" className="h-full w-full border-0 bg-background" />;
}
