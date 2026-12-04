'use client';

// DESKTOP-PANELS-LAYOUT (대표 12-03 23:52) — the desktop window's center: the chat, and «Split terminal» opens a real shell below
// (or beside) it in the project's folder. The shell is the terminal page's own XtermView (one terminal stack); its id is a
// `split-…` shell, so it never shows up as a terminal tab. Desktop app only: a browser tab renders the chat unchanged.
// Rules + numbers: lib/center-terminal-split.ts ← graphs/policies/desktop-panels-layout.yaml `center.terminal`.
// DESKTOP-TERM-SPLIT (대표 12-04 08:13): the terminal area holds panes — split right/down (buttons + keys), each new pane asks
// what to run (codex · claude · agy · eln · shell), «Grid» shows every pane at once, «Expand» gives the area the whole center.
// The pane layout is remembered per project (lib/terminal-pane-tree.ts ← graphs/policies/desktop-terminal-launchers.yaml).

import { useCallback, useEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { Columns2, LayoutGrid, Maximize2, Minimize2, PanelBottom, PanelRight, Rows2, SquareTerminal, X } from 'lucide-react';
import { TerminalPaneGrid } from '@/components/terminal/TerminalPaneGrid';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { debugLog } from '@/lib/debug';
import {
  applyCenterTerminalAction,
  CENTER_TERMINAL_EVENT,
  centerTerminalPolicy,
  clampTerminalRatio,
  folderBasename,
  isCenterTerminalToggleKey,
  loadCenterTerminalState,
  newCenterTerminalId,
  parseCenterTerminalAction,
  ratioFromPointer,
  saveCenterTerminalState,
  type CenterTerminalAction,
  type CenterTerminalState,
} from '@/lib/center-terminal-split';
import { newSplitTerminalId } from '@/components/terminal/pane-split-state';
import {
  closePane,
  defaultLauncher,
  focusNeighbor,
  LAST_LAUNCHER_KEY,
  parseTerminalPanesCommand,
  setFocus,
  TERMINAL_PANES_CHANGED_EVENT,
  TERMINAL_PANES_EVENT,
  initialPaneLayout,
  loadPaneLayout,
  paneKeyAction,
  paneLeaves,
  savePaneLayout,
  splitPane,
  terminalLaunchers,
  toggleFull,
  toggleGridView,
  unknownLauncherStatuses,
  type DesktopTerminalLauncherStatus,
  type IdMint,
  type PaneLayout,
  type SplitDirection,
} from '@/lib/terminal-pane-tree';
import { DESKTOP_TERMINAL_LAUNCHERS_PATH } from '../../../../../src/maturity/desktop-terminal-launchers';

const PANE_MINT: IdMint = {
  pane: () => `pane-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`,
  terminal: () => newSplitTerminalId(Date.now(), Math.random()),
};

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function currentProjectId(): string | null {
  try { return new URLSearchParams(window.location.search).get('project')?.trim() || null; } catch { return null; }
}

export function CenterTerminalSplit({ children }: { children: ReactNode }) {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => { setDesktop(typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent)); }, []);
  if (!desktop) return <>{children}</>;
  return <DesktopCenter>{children}</DesktopCenter>;
}

function DesktopCenter({ children }: { children: ReactNode }) {
  const policy = centerTerminalPolicy();
  const launcherPolicy = terminalLaunchers();
  const [panes, setPanes] = useState<PaneLayout | null>(null);
  const panesRef = useRef(panes);
  panesRef.current = panes;
  const [launchers, setLaunchers] = useState<DesktopTerminalLauncherStatus[]>(() => unknownLauncherStatuses(launcherPolicy));
  const [lastLauncher, setLastLauncher] = useState<string | null>(null);
  useEffect(() => { try { setLastLauncher(storage()?.getItem(LAST_LAUNCHER_KEY) ?? null); } catch { /* no memory */ } }, []);
  const remember = useCallback((launcherId: string): void => {
    setLastLauncher(launcherId);
    try { storage()?.setItem(LAST_LAUNCHER_KEY, launcherId); } catch { /* the pick still applies */ }
    debugLog('desktop.split.agent', { agent: launcherId, panes: panesRef.current ? paneLeaves(panesRef.current.root).length : 0 });
  }, []);
  const { client, sessionId } = useDaemon();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [state, setState] = useState<CenterTerminalState | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  // The shell takes its folder only when it is spawned: wait for the project lookup before mounting it.
  const [folderReady, setFolderReady] = useState(false);
  const [size, setSize] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  // The project comes from the URL (?project=…); read after mount (static export: no window during prerender).
  useEffect(() => {
    const read = (): void => {
      const id = currentProjectId();
      setProjectId(id);
      setState(loadCenterTerminalState(storage(), policy, id));
      setPanes(loadPaneLayout(storage(), launcherPolicy, id));
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [policy, launcherPolicy]);

  // Which launchers the pane shell can run (the daemon looks on its PATH). Unknown until it answers: all are offered.
  useEffect(() => {
    let live = true;
    void client.fetchJson<{ launchers?: DesktopTerminalLauncherStatus[] }>(DESKTOP_TERMINAL_LAUNCHERS_PATH).then((body) => {
      if (live && Array.isArray(body.launchers) && body.launchers.length > 0) setLaunchers(body.launchers);
    }).catch((e: unknown) => debugLog('desktop.center-terminal.launchers-error', { reason: String(e) }));
    return () => { live = false; };
  }, [client]);

  // The project's folder (daemon path — inside WSL on Windows): the shell starts there. No project → the daemon's default.
  useEffect(() => {
    setFolder(null);
    setFolderReady(false);
    if (!projectId) { setFolderReady(true); return; }
    let live = true;
    void client.fetchJson<{ projects?: Array<{ id?: unknown; primaryFolder?: unknown }> }>('/v1/projects').then((body) => {
      const found = body.projects?.find((p) => p.id === projectId);
      if (live && typeof found?.primaryFolder === 'string') setFolder(found.primaryFolder);
    }).catch((e: unknown) => debugLog('desktop.center-terminal.projects-error', { reason: String(e) }))
      .finally(() => { if (live) setFolderReady(true); });
    return () => { live = false; };
  }, [client, projectId]);

  const update = useCallback((next: CenterTerminalState): void => {
    setState(next);
    saveCenterTerminalState(storage(), policy, currentProjectId(), next);
  }, [policy]);

  const destroy = useCallback((terminalId: string): void => {
    if (!sessionId) return;
    void client.connectAcp({ sessionId }).send('terminal/destroy', { sessionId, terminalId })
      .catch((e: unknown) => debugLog('desktop.center-terminal.destroy-error', { terminalId, reason: String(e) }));
  }, [client, sessionId]);

  const updatePanes = useCallback((next: PaneLayout | null): void => {
    setPanes(next);
    panesRef.current = next;
    savePaneLayout(storage(), launcherPolicy, currentProjectId(), next);
    // The sidebar lists this project's terminal sessions: tell it to re-read.
    window.dispatchEvent(new CustomEvent(TERMINAL_PANES_CHANGED_EVENT, { detail: { projectId: currentProjectId() } }));
  }, [launcherPolicy]);

  const act = useCallback((action: CenterTerminalAction): void => {
    const current = stateRef.current;
    if (!current) return;
    const next = applyCenterTerminalAction(current, action, () => newCenterTerminalId(Date.now(), Math.random()));
    if (action === 'close') {
      // Every pane's shell ends with the area (a pane still on its picker never started one).
      const layout = panesRef.current;
      for (const pane of layout ? paneLeaves(layout.root) : []) if (pane.launcher !== null) destroy(pane.terminalId);
      if (current.terminalId && !(layout && paneLeaves(layout.root).some((pane) => pane.terminalId === current.terminalId))) destroy(current.terminalId);
      updatePanes(null);
    } else if (next.open && next.terminalId && !panesRef.current) {
      // The first pane asks what to run.
      updatePanes(initialPaneLayout(PANE_MINT, { terminalId: next.terminalId, launcher: null }));
    }
    debugLog('desktop.center-terminal.action', { action, open: next.open, terminalId: next.terminalId });
    update(next);
  }, [destroy, update, updatePanes]);

  const splitAt = useCallback((paneId: string, direction: SplitDirection): void => {
    const layout = panesRef.current;
    if (!layout) return;
    const next = splitPane(layout, paneId, direction, PANE_MINT, launcherPolicy.panes.maxPanes);
    debugLog('desktop.center-terminal.split', { direction, panes: paneLeaves(next.root).length });
    updatePanes(next);
  }, [launcherPolicy, updatePanes]);

  /** ⌘T · sidebar «New terminal»: open the area (its first pane asks) or split the focused pane right (the new pane asks). */
  const newPane = useCallback((): void => {
    const layout = panesRef.current;
    if (!stateRef.current?.open || !layout) { act('open'); return; }
    splitAt(layout.focus, 'right');
  }, [act, splitAt]);

  const focusPane = useCallback((paneId: string): void => {
    if (!stateRef.current?.open) act('open');
    const layout = panesRef.current;
    if (layout) updatePanes(setFocus(layout, paneId));
  }, [act, updatePanes]);

  const closeAt = useCallback((paneId: string): void => {
    const layout = panesRef.current;
    if (!layout) return;
    const pane = paneLeaves(layout.root).find((leaf) => leaf.id === paneId);
    const next = closePane(layout, paneId);
    if (next === null) { act('close'); return; }
    if (pane && pane.launcher !== null) destroy(pane.terminalId);
    debugLog('desktop.center-terminal.close-pane', { panes: paneLeaves(next.root).length });
    updatePanes(next);
  }, [act, destroy, updatePanes]);

  // Keyboard (Ctrl+`) and the desktop main process's page event.
  useEffect(() => {
    const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
    const onKey = (event: KeyboardEvent): void => {
      if (isCenterTerminalToggleKey(event, isMac)) {
        event.preventDefault();
        act('toggle');
        return;
      }
      // Pane keys (they never reach the shell). ⌘T works with the area closed too; the others while it is open.
      const pane = paneKeyAction(event, isMac);
      if (!pane) return;
      const layout = panesRef.current;
      if (pane.kind === 'new') { event.preventDefault(); event.stopPropagation(); newPane(); return; }
      if (!layout || !stateRef.current?.open) return;
      event.preventDefault();
      event.stopPropagation();
      if (pane.kind === 'split') splitAt(layout.focus, pane.direction);
      else if (pane.kind === 'close') closeAt(layout.focus);
      else if (pane.kind === 'focus') updatePanes(focusNeighbor(layout, pane.direction));
      else updatePanes(toggleGridView(layout));
    };
    const onEvent = (event: Event): void => {
      const action = parseCenterTerminalAction((event as CustomEvent).detail);
      if (action) act(action);
    };
    const onPanes = (event: Event): void => {
      const command = parseTerminalPanesCommand((event as CustomEvent).detail);
      if (command?.action === 'new') newPane();
      else if (command?.action === 'focus') focusPane(command.paneId);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(CENTER_TERMINAL_EVENT, onEvent);
    window.addEventListener(TERMINAL_PANES_EVENT, onPanes);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(CENTER_TERMINAL_EVENT, onEvent);
      window.removeEventListener(TERMINAL_PANES_EVENT, onPanes);
    };
  }, [act, splitAt, closeAt, updatePanes, newPane, focusPane]);

  const placement = state?.placement ?? policy.defaultPlacement;
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = (): void => setSize(placement === 'bottom' ? el.clientHeight : el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [placement, state?.open]);

  const onDividerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const el = containerRef.current;
    if (!el || !state) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const rect = el.getBoundingClientRect();
    const total = placement === 'bottom' ? rect.height : rect.width;
    let latest = state.ratio;
    const move = (e: PointerEvent): void => {
      const at = placement === 'bottom' ? e.clientY - rect.top : e.clientX - rect.left;
      latest = ratioFromPointer(at, total, policy);
      setState((s) => (s ? { ...s, ratio: latest } : s));
    };
    const up = (e: PointerEvent): void => {
      target.releasePointerCapture(e.pointerId);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      const s = stateRef.current;
      if (s) update({ ...s, ratio: latest });
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  const open = !!state?.open && !!state.terminalId && !!sessionId;
  // An open area without a remembered layout starts with its own terminal as the first pane (it asks what to run).
  useEffect(() => {
    if (open && !panes && state?.terminalId) updatePanes(initialPaneLayout(PANE_MINT, { terminalId: state.terminalId, launcher: null }));
  }, [open, panes, state?.terminalId, updatePanes]);
  const layout = open ? panes : null;
  const full = !!layout?.full;
  const paneCount = layout ? paneLeaves(layout.root).length : 0;
  const ratio = state && size > 0 ? clampTerminalRatio(state.ratio, size, policy) : state?.ratio ?? policy.ratio;
  const terminalBasis = `calc((100% - ${policy.dividerPx}px) * ${ratio.toFixed(4)})`;
  const title = folderBasename(folder);

  return (
    <div ref={containerRef} data-center-split={open ? placement : 'none'} className={`relative flex h-full min-h-0 min-w-0 ${placement === 'bottom' ? 'flex-col' : 'flex-row'}`}>
      <div className={`relative min-h-0 min-w-0 flex-1 ${open && full ? 'hidden' : ''}`}>
        {children}
        {!open && (
          <button
            type="button"
            onClick={() => act('open')}
            title="Split terminal (Ctrl+` · ⌘J)"
            aria-label="Split terminal"
            className="absolute right-3 top-2 z-20 inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background/90 px-2 text-xs text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground"
          >
            <SquareTerminal className="h-3.5 w-3.5" aria-hidden="true" /> Split terminal
          </button>
        )}
      </div>
      {open && state?.terminalId && layout && (
        <>
          {!full && <div
            role="separator"
            aria-orientation={placement === 'bottom' ? 'horizontal' : 'vertical'}
            aria-label="Resize the terminal"
            onPointerDown={onDividerDown}
            onDoubleClick={() => state && update({ ...state, ratio: policy.ratio })}
            style={placement === 'bottom' ? { height: policy.dividerPx } : { width: policy.dividerPx }}
            className={`shrink-0 bg-border hover:bg-primary/40 ${placement === 'bottom' ? 'cursor-row-resize' : 'cursor-col-resize'}`}
          />}
          <section
            aria-label="Terminal"
            data-center-terminal={state.terminalId}
            data-center-terminal-panes={paneCount}
            style={full ? { flexBasis: '100%', flexGrow: 1, flexShrink: 1 } : { flexBasis: terminalBasis, flexGrow: 0, flexShrink: 0 }}
            className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          >
            <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-background px-2 text-xs">
              <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="truncate font-medium text-foreground">{title ? `Terminal · ${title}` : 'Terminal'}</span>
              {paneCount > 1 && <span className="shrink-0 text-muted-foreground">{paneCount} panes</span>}
              <span className="flex-1" />
              <button
                type="button"
                disabled={paneCount >= launcherPolicy.panes.maxPanes}
                onClick={() => splitAt(layout.focus, 'right')}
                title="Split right (⌘D · Alt+Shift+=)"
                aria-label="Split the focused pane right"
                className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted disabled:opacity-40"
              >
                <Columns2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={paneCount >= launcherPolicy.panes.maxPanes}
                onClick={() => splitAt(layout.focus, 'down')}
                title="Split down (⌘⇧D · Alt+Shift+-)"
                aria-label="Split the focused pane down"
                className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted disabled:opacity-40"
              >
                <Rows2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-pressed={layout.view === 'grid'}
                onClick={() => updatePanes(toggleGridView(layout))}
                title="See all panes at once (⌘⇧G · Alt+Shift+G)"
                aria-label="Grid of all panes"
                className={`inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted ${layout.view === 'grid' ? 'bg-muted text-foreground' : ''}`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-pressed={full}
                onClick={() => updatePanes(toggleFull(layout))}
                title={full ? 'Show the chat again' : 'Give the terminals the whole center'}
                aria-label={full ? 'Show the chat again' : 'Expand the terminals'}
                className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted"
              >
                {full ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => update({ ...state, placement: placement === 'bottom' ? 'right' : 'bottom' })}
                title={placement === 'bottom' ? 'Move the terminal to the right' : 'Move the terminal to the bottom'}
                aria-label={placement === 'bottom' ? 'Move the terminal to the right' : 'Move the terminal to the bottom'}
                className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted"
              >
                {placement === 'bottom' ? <PanelRight className="h-3.5 w-3.5" /> : <PanelBottom className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => act('toggle')}
                title="Hide the terminal (it keeps running) · Ctrl+`"
                aria-label="Hide the terminal"
                className="inline-flex h-6 items-center rounded px-1.5 text-muted-foreground hover:bg-muted"
              >
                Hide
              </button>
              <button
                type="button"
                onClick={() => act('close')}
                title="Close the terminal (ends its shell)"
                aria-label="Close the terminal"
                className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <TerminalPaneGrid
              layout={layout}
              onLayout={updatePanes}
              onSplit={splitAt}
              onClose={closeAt}
              policy={launcherPolicy}
              launchers={launchers}
              sessionId={sessionId!}
              cwd={folder}
              ready={folderReady}
              canSplit={paneCount < launcherPolicy.panes.maxPanes}
              defaultLauncher={defaultLauncher(launchers, lastLauncher)}
              onPicked={remember}
            />
          </section>
        </>
      )}
    </div>
  );
}
