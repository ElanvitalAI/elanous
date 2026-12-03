'use client';

// DESKTOP-PANELS-LAYOUT (대표 12-03 23:52) — the desktop window's center: the chat, and «Split terminal» opens a real shell below
// (or beside) it in the project's folder. The shell is the terminal page's own XtermView (one terminal stack); its id is a
// `split-…` shell, so it never shows up as a terminal tab. Desktop app only: a browser tab renders the chat unchanged.
// Rules + numbers: lib/center-terminal-split.ts ← graphs/policies/desktop-panels-layout.yaml `center.terminal`.

import { useCallback, useEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { PanelBottom, PanelRight, SquareTerminal, X } from 'lucide-react';
import { XtermViewLazy as XtermView } from '@/components/terminal/XtermView.lazy';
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
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [policy]);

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

  const act = useCallback((action: CenterTerminalAction): void => {
    const current = stateRef.current;
    if (!current) return;
    const next = applyCenterTerminalAction(current, action, () => newCenterTerminalId(Date.now(), Math.random()));
    if (action === 'close' && current.terminalId) destroy(current.terminalId);
    debugLog('desktop.center-terminal.action', { action, open: next.open, terminalId: next.terminalId });
    update(next);
  }, [destroy, update]);

  // Keyboard (Ctrl+` · ⌘J on macOS) and the desktop main process's page event.
  useEffect(() => {
    const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
    const onKey = (event: KeyboardEvent): void => {
      if (!isCenterTerminalToggleKey(event, isMac)) return;
      event.preventDefault();
      act('toggle');
    };
    const onEvent = (event: Event): void => {
      const action = parseCenterTerminalAction((event as CustomEvent).detail);
      if (action) act(action);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(CENTER_TERMINAL_EVENT, onEvent);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(CENTER_TERMINAL_EVENT, onEvent);
    };
  }, [act]);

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
  const ratio = state && size > 0 ? clampTerminalRatio(state.ratio, size, policy) : state?.ratio ?? policy.ratio;
  const terminalBasis = `calc((100% - ${policy.dividerPx}px) * ${ratio.toFixed(4)})`;
  const title = folderBasename(folder);

  return (
    <div ref={containerRef} data-center-split={open ? placement : 'none'} className={`relative flex h-full min-h-0 min-w-0 ${placement === 'bottom' ? 'flex-col' : 'flex-row'}`}>
      <div className="relative min-h-0 min-w-0 flex-1">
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
      {open && state?.terminalId && (
        <>
          <div
            role="separator"
            aria-orientation={placement === 'bottom' ? 'horizontal' : 'vertical'}
            aria-label="Resize the terminal"
            onPointerDown={onDividerDown}
            onDoubleClick={() => state && update({ ...state, ratio: policy.ratio })}
            style={placement === 'bottom' ? { height: policy.dividerPx } : { width: policy.dividerPx }}
            className={`shrink-0 bg-border hover:bg-primary/40 ${placement === 'bottom' ? 'cursor-row-resize' : 'cursor-col-resize'}`}
          />
          <section
            aria-label="Terminal"
            data-center-terminal={state.terminalId}
            style={{ flexBasis: terminalBasis, flexGrow: 0, flexShrink: 0 }}
            className="flex min-h-0 min-w-0 flex-col overflow-hidden"
          >
            <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-background px-2 text-xs">
              <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="truncate font-medium text-foreground">{title ? `Terminal · ${title}` : 'Terminal'}</span>
              <span className="flex-1" />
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
            <div className="relative min-h-0 flex-1">
              {folderReady && <XtermView
                key={state.terminalId}
                sessionId={sessionId}
                terminalId={state.terminalId}
                {...(folder ? { cwd: folder } : {})}
              />}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
