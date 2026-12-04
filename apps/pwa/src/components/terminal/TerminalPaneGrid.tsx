'use client';

// DESKTOP-TERM-SPLIT (대표 12-04 08:13) — the desktop terminal area: panes split right/down, each first asks what to run
// (codex · claude · agy · eln · shell — only what is installed; the rest greyed with its install line), resizable dividers,
// close, focus, and a «see all at once» grid. Rules: lib/terminal-pane-tree.ts. Every pane is placed absolutely from its
// rectangle, so splitting, closing and switching to the grid never remount a running terminal.

import { useEffect, useRef, type ComponentType, type PointerEvent as ReactPointerEvent } from 'react';
import { Columns2, Rows2, SquareTerminal, X } from 'lucide-react';
import { XtermViewLazy as XtermView } from '@/components/terminal/XtermView.lazy';
import {
  chooseLauncher,
  clampPaneRatio,
  launcherForKey,
  launcherStartLine,
  paneLeaves,
  paneRects,
  setFocus,
  setSplitRatio,
  splitFrames,
  type DesktopTerminalLauncherStatus,
  type DesktopTerminalLaunchers,
  type PaneLayout,
  type PaneLeaf,
  type SplitDirection,
} from '@/lib/terminal-pane-tree';

export interface TerminalPaneGridProps {
  readonly layout: PaneLayout;
  readonly onLayout: (next: PaneLayout) => void;
  readonly onSplit: (paneId: string, direction: SplitDirection) => void;
  readonly onClose: (paneId: string) => void;
  readonly policy: DesktopTerminalLaunchers;
  readonly launchers: readonly DesktopTerminalLauncherStatus[];
  readonly sessionId: string;
  /** The project's folder: every new pane's shell starts there. */
  readonly cwd: string | null;
  /** False until the project's folder is known (a shell takes its folder only when it is spawned). */
  readonly ready: boolean;
  readonly canSplit: boolean;
  /** The picker's Enter (the last pick, else the first installed). */
  readonly defaultLauncher: string | null;
  /** A pick was made (remembered as the next default). */
  readonly onPicked?: (launcherId: string) => void;
  /** The terminal of a started pane (the page's XtermView; a test passes its own). */
  readonly Terminal?: ComponentType<{ sessionId: string; terminalId: string; cwd?: string; startLine?: string }>;
}

const pct = (share: number): string => `${(share * 100).toFixed(4)}%`;

export function launcherLabel(launchers: readonly DesktopTerminalLauncherStatus[], id: string | null): string {
  if (!id) return 'New pane';
  return launchers.find((launcher) => launcher.id === id)?.label ?? id;
}

export function TerminalPaneGrid(props: TerminalPaneGridProps) {
  const { layout, onLayout, policy, launchers } = props;
  const Terminal = props.Terminal ?? XtermView;
  const areaRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const leaves = paneLeaves(layout.root);
  const rects = new Map(paneRects(layout).map((rect) => [rect.id, rect]));
  const half = policy.panes.dividerPx / 2;

  const onDividerDown = (event: ReactPointerEvent<HTMLDivElement>, path: string): void => {
    const area = areaRef.current;
    const frame = splitFrames(layoutRef.current).find((candidate) => candidate.path === path);
    if (!area || !frame) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const box = area.getBoundingClientRect();
    const move = (e: PointerEvent): void => {
      const along = frame.dir === 'row' ? box.width * frame.w : box.height * frame.h;
      const start = frame.dir === 'row' ? box.left + box.width * frame.x : box.top + box.height * frame.y;
      const at = (frame.dir === 'row' ? e.clientX : e.clientY) - start;
      onLayout(setSplitRatio(layoutRef.current, path, clampPaneRatio(at / along, along, policy.panes.minPanePx)));
    };
    const up = (e: PointerEvent): void => {
      target.releasePointerCapture(e.pointerId);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  const pick = (pane: PaneLeaf, launcherId: string): void => {
    const status = launchers.find((launcher) => launcher.id === launcherId);
    if (!status?.installed) return;
    onLayout(chooseLauncher(layoutRef.current, pane.id, launcherId));
    props.onPicked?.(launcherId);
  };

  return (
    <div ref={areaRef} data-terminal-panes={leaves.length} data-terminal-view={layout.view} className="relative min-h-0 flex-1 overflow-hidden bg-background">
      {leaves.map((pane) => {
        const rect = rects.get(pane.id)!;
        const focused = layout.focus === pane.id;
        const startLine = launcherStartLine(policy, pane.launcher);
        return (
          <section
            key={pane.id}
            aria-label={`Terminal pane · ${launcherLabel(launchers, pane.launcher)}`}
            data-terminal-pane={pane.id}
            data-terminal-launcher={pane.launcher ?? 'none'}
            data-terminal-pane-focused={focused ? 'true' : undefined}
            onPointerDownCapture={() => { if (!focused) onLayout(setFocus(layoutRef.current, pane.id)); }}
            style={{ position: 'absolute', left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h), padding: half }}
            className="flex min-h-0 min-w-0 flex-col"
          >
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm border ${focused ? 'border-primary/70' : 'border-border'}`}>
              <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border bg-muted/40 px-2 text-xs">
                <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span className="truncate font-medium text-foreground">{launcherLabel(launchers, pane.launcher)}</span>
                <span className="flex-1" />
                <button type="button" disabled={!props.canSplit} onClick={() => props.onSplit(pane.id, 'right')}
                  title="Split right" aria-label="Split right"
                  className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted disabled:opacity-40">
                  <Columns2 className="h-3.5 w-3.5" />
                </button>
                <button type="button" disabled={!props.canSplit} onClick={() => props.onSplit(pane.id, 'down')}
                  title="Split down" aria-label="Split down"
                  className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted disabled:opacity-40">
                  <Rows2 className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={() => props.onClose(pane.id)} title="Close pane" aria-label="Close pane"
                  className="inline-flex h-5 w-5 items-center justify-center rounded hover:bg-muted">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="relative min-h-0 flex-1">
                {pane.launcher === null ? (
                  <LauncherPicker launchers={launchers} defaultId={props.defaultLauncher} autoFocus={focused} onPick={(id) => pick(pane, id)} />
                ) : props.ready ? (
                  <Terminal
                    key={pane.terminalId}
                    sessionId={props.sessionId}
                    terminalId={pane.terminalId}
                    {...(props.cwd ? { cwd: props.cwd } : {})}
                    {...(startLine ? { startLine } : {})}
                  />
                ) : null}
              </div>
            </div>
          </section>
        );
      })}
      {splitFrames(layout).map((frame) => (
        <div
          key={`divider-${frame.path}`}
          role="separator"
          aria-orientation={frame.dir === 'row' ? 'vertical' : 'horizontal'}
          aria-label="Resize panes"
          onPointerDown={(event) => onDividerDown(event, frame.path)}
          onDoubleClick={() => onLayout(setSplitRatio(layoutRef.current, frame.path, 0.5))}
          style={frame.dir === 'row'
            ? { position: 'absolute', left: `calc(${pct(frame.x + frame.w * frame.ratio)} - ${half}px)`, top: pct(frame.y), width: policy.panes.dividerPx, height: pct(frame.h) }
            : { position: 'absolute', top: `calc(${pct(frame.y + frame.h * frame.ratio)} - ${half}px)`, left: pct(frame.x), height: policy.panes.dividerPx, width: pct(frame.w) }}
          className={`z-10 hover:bg-primary/40 ${frame.dir === 'row' ? 'cursor-col-resize' : 'cursor-row-resize'}`}
        />
      ))}
    </div>
  );
}

/** «What should this pane run?» — installed launchers pick on click or their key; the rest are greyed with how to install. */
export function LauncherPicker({ launchers, onPick, autoFocus, defaultId = null }: {
  launchers: readonly DesktopTerminalLauncherStatus[];
  defaultId?: string | null;
  onPick: (id: string) => void;
  autoFocus?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus?.(); }, [autoFocus]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Open in new pane"
      data-terminal-picker
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const id = event.key === 'Enter' ? defaultId : launcherForKey(launchers, event.key);
        if (!id) return;
        event.preventDefault();
        onPick(id);
      }}
      className="absolute inset-0 flex items-center justify-center overflow-auto p-3 outline-none"
    >
      <div className="w-full max-w-xs space-y-1">
        <p className="mb-2 text-center text-xs font-medium text-muted-foreground">Open in new pane</p>
        {launchers.map((launcher) => (
          <button
            key={launcher.id}
            type="button"
            disabled={!launcher.installed}
            onClick={() => onPick(launcher.id)}
            data-terminal-launcher-option={launcher.id}
            data-terminal-launcher-default={launcher.id === defaultId ? 'true' : undefined}
            title={launcher.installed ? `Run ${launcher.command || 'a shell'} here` : `Not installed · ${launcher.install}`}
            className={`flex w-full items-center gap-2 rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted ${launcher.id === defaultId ? 'border-primary/60 bg-primary/5' : 'border-border bg-background'} disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-background`}
          >
            <kbd className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{launcher.key}</kbd>
            <span className="font-medium">{launcher.label}</span>
            {launcher.command && <span className="font-mono text-xs text-muted-foreground">{launcher.command}</span>}
            {launcher.id === defaultId && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">⏎ default</span>}
            {!launcher.installed && <span className="ml-auto truncate text-[11px] text-muted-foreground">Not installed</span>}
          </button>
        ))}
        {launchers.some((launcher) => !launcher.installed) && (
          <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground" data-terminal-install-hints>
            {launchers.filter((launcher) => !launcher.installed).map((launcher) => (
              <li key={launcher.id} className="truncate" title={launcher.install}>
                Install {launcher.label}: <code className="font-mono">{launcher.install}</code>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
