'use client';

// DESKTOP-TERM-SPLIT (대표 12-04 08:13) — the desktop terminal area: panes split right/down, each first asks what to run
// (codex · claude · agy · eln · shell — only what is installed; the rest greyed with its install line), resizable dividers,
// close, focus, and a «see all at once» grid. Rules: lib/terminal-pane-tree.ts. Every pane is placed absolutely from its
// rectangle, so splitting, closing and switching to the grid never remount a running terminal.

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type PointerEvent as ReactPointerEvent } from 'react';
import { Columns2, Rows2, SquareTerminal, X } from 'lucide-react';
import { XtermViewLazy as XtermView } from '@/components/terminal/XtermView.lazy';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { liveCopilotSource, type CopilotSource } from '@/lib/copilot-source';
import {
  StageHandoffArrows,
  StageMemberBadge,
  StageNeedsYouCard,
  StageOrganFrame,
  StageProgressMeter,
  StageResultsShelf,
  StageSpeechBubble,
  memberBadgeTone,
  memberStateWord,
  memberStatusTone,
} from '@/components/stage/StageShared';
import {
  copilotView,
  launcherToCopilotBody,
  type CopilotMember,
  type CopilotShelfItem,
  type CopilotView as CopilotViewModel,
} from '../../../../../src/copilot/copilot-view';
import type { CopilotBodyId } from '../../../../../src/copilot/event-schema';
import {
  chooseLauncher,
  clampPaneRatio,
  launcherFixLine,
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

const LIVE_STAGE_POLL_MS = 400;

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
  /** Optional copilot source override (defaults to the daemon's live copilot source when inside DaemonProvider). */
  readonly copilotSource?: CopilotSource;
  /** Optional explicit copilot run id to display over the panes. */
  readonly copilotRunId?: string | null;
  /** Optional pre-supplied copilot event stream lines (takes precedence over polling). */
  readonly copilotEvents?: readonly unknown[];
}

function usePaneCopilotView(
  source: CopilotSource | null,
  explicitRunId: string | null | undefined,
  cwd: string | null,
  directEvents: readonly unknown[] | undefined,
): { view: CopilotViewModel | null; refresh: () => void; error: string | null } {
  const [streamView, setStreamView] = useState<CopilotViewModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const linesRef = useRef<unknown[]>([]);
  const lastSeqRef = useRef(0);
  const activeRunRef = useRef<string | null>(null);

  const directView = useMemo(
    () => (directEvents ? copilotView(directEvents) : null),
    [directEvents],
  );

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (directEvents || !source) {
      setStreamView(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const resetRun = (nextRun: string | null) => {
      if (activeRunRef.current === nextRun) return;
      activeRunRef.current = nextRun;
      linesRef.current = [];
      lastSeqRef.current = 0;
      if (!nextRun) setStreamView(null);
    };

    const step = async () => {
      if (cancelled) return;
      let runId = explicitRunId ?? null;
      if (!runId) {
        const listed = await source.runs();
        if (cancelled) return;
        if (listed.kind === 'ok') {
          const rows = listed.value;
          const matchCwd = cwd ? rows.filter((r) => r.workdir === cwd) : rows;
          const pool = matchCwd.length > 0 ? matchCwd : rows;
          const picked = pool.find((r) => r.active) ?? pool[0] ?? null;
          runId = picked?.run ?? null;
        }
      }
      resetRun(runId);
      let keepPolling = false;
      if (runId) {
        const res = await source.events(runId, lastSeqRef.current);
        if (cancelled) return;
        if (res.kind === 'ok') {
          setError(null);
          if (res.value.events.length > 0) {
            linesRef.current = [...linesRef.current, ...res.value.events];
            const folded = copilotView(linesRef.current);
            lastSeqRef.current = folded.lastSeq;
            setStreamView(folded);
          } else if (linesRef.current.length === 0) {
            setStreamView(null);
          }
          keepPolling = res.value.active;
        } else if (res.kind === 'error') {
          setError(res.message);
        }
      } else {
        keepPolling = true;
      }
      if (!cancelled && keepPolling) {
        timer = setTimeout(() => { void step(); }, LIVE_STAGE_POLL_MS);
      }
    };

    void step();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [source, explicitRunId, cwd, directEvents, tick]);

  return { view: directView ?? streamView, refresh, error };
}

const pct = (share: number): string => `${(share * 100).toFixed(4)}%`;

export function launcherLabel(launchers: readonly DesktopTerminalLauncherStatus[], id: string | null): string {
  if (!id) return 'New pane';
  return launchers.find((launcher) => launcher.id === id)?.label ?? id;
}

export function TerminalPaneGrid(props: TerminalPaneGridProps) {
  const { layout, onLayout, policy, launchers } = props;
  const Terminal = props.Terminal ?? XtermView;
  const daemon = useOptionalDaemon();
  const source = useMemo(
    () => props.copilotSource ?? (daemon ? liveCopilotSource(daemon.client) : null),
    [props.copilotSource, daemon],
  );
  const { view, refresh, error: copilotError } = usePaneCopilotView(source, props.copilotRunId, props.cwd, props.copilotEvents);
  const [shelfPreview, setShelfPreview] = useState<{ path: string; body: string } | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const leaves = paneLeaves(layout.root);
  const rects = new Map(paneRects(layout).map((rect) => [rect.id, rect]));
  const half = policy.panes.dividerPx / 2;

  const memberByBody = useMemo(() => {
    const map = new Map<CopilotBodyId, CopilotMember>();
    if (view) {
      for (const m of view.members) map.set(m.body, m);
    }
    return map;
  }, [view]);

  const stageActive = Boolean(view && view.goal);

  const openShelfItem = async (item: CopilotShelfItem): Promise<void> => {
    if (!source || !view?.run) {
      setShelfPreview({ path: item.artifact.path, body: `${item.artifact.mime} (${item.artifact.bytes} B)` });
      return;
    }
    const res = await source.preview(view.run, item.seq, item.artifact.mime);
    if (res.kind === 'ok') {
      setShelfPreview({
        path: item.artifact.path,
        body: 'text' in res.value ? res.value.text.split('\n').slice(0, 12).join('\n') : res.value.url,
      });
    }
  };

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

  const paneGrid = (
    <div ref={areaRef} data-terminal-panes={leaves.length} data-terminal-view={layout.view} className="relative min-h-0 flex-1 overflow-hidden bg-background">
      {leaves.map((pane) => {
        const rect = rects.get(pane.id)!;
        const focused = layout.focus === pane.id;
        const startLine = launcherStartLine(policy, pane.launcher);
        const bodyId = launcherToCopilotBody(pane.launcher);
        const member = bodyId ? memberByBody.get(bodyId) : undefined;
        const standbyMember: CopilotMember | null =
          stageActive && bodyId && !member
            ? {
                body: bodyId,
                via: bodyId === 'elanous' ? 'native' : 'structured',
                role: 'standby',
                brain: bodyId === 'elanous' ? 'native' : 'structured',
                parts: [],
                state: view?.finished?.verdict === 'done' ? 'done' : 'idle',
                lastLine: null,
                lastMessage: null,
                seq: 0,
              }
            : null;
        const badgeMember = member ?? standbyMember;
        const speech = member?.lastMessage ?? (member?.lastLine ? { kind: 'reply', text: member.lastLine } : null);
        return (
          <section
            key={pane.id}
            aria-label={`Terminal pane · ${launcherLabel(launchers, pane.launcher)}`}
            data-terminal-pane={pane.id}
            data-terminal-launcher={pane.launcher ?? 'none'}
            data-terminal-pane-focused={focused ? 'true' : undefined}
            data-stage-organ-member={member ? member.body : undefined}
            onPointerDownCapture={() => { if (!focused) onLayout(setFocus(layoutRef.current, pane.id)); }}
            style={{ position: 'absolute', left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h), padding: half }}
            className="flex min-h-0 min-w-0 flex-col"
          >
            <div className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm border ${focused ? 'border-primary/70' : member ? 'border-primary/40' : 'border-border'}`}>
              <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border bg-muted/40 px-2 text-xs">
                <SquareTerminal className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span className="truncate font-medium text-foreground">{launcherLabel(launchers, pane.launcher)}</span>
                {badgeMember && (
                  <StageMemberBadge
                    body={badgeMember.body}
                    role={badgeMember.role ?? 'member'}
                    brain={badgeMember.brain ?? (badgeMember.via === 'native' ? 'native' : badgeMember.via === 'pty' ? 'screen' : 'structured')}
                    state={badgeMember.state}
                    stateLabel={memberStateWord(badgeMember.state)}
                    dotStatus={memberStatusTone(badgeMember.state)}
                    badgeTone={memberBadgeTone(badgeMember.state)}
                  />
                )}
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
              {speech && (
                <div className="shrink-0 border-b border-border/60 bg-background/80 px-1.5 py-1">
                  <StageSpeechBubble body={badgeMember!.body} kind={speech.kind} text={speech.text} />
                </div>
              )}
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
      {stageActive && view && (
        <StageHandoffArrows
          handoffs={view.handoffs ?? []}
          panes={leaves.map((leaf) => {
            const r = rects.get(leaf.id)!;
            return { id: leaf.id, body: launcherToCopilotBody(leaf.launcher), x: r.x, y: r.y, w: r.w, h: r.h };
          })}
        />
      )}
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

  if (!stageActive || !view || !view.goal) {
    return paneGrid;
  }

  const organState: 'live' | 'done' | 'needs-you' | 'failed' =
    view.needsYou.length > 0 || view.finished?.verdict === 'needs-you'
      ? 'needs-you'
      : view.finished?.verdict === 'done'
        ? 'done'
        : view.finished?.verdict === 'failed'
          ? 'failed'
          : 'live';

  const organPaneCount = leaves.filter((leaf) => {
    const b = launcherToCopilotBody(leaf.launcher);
    return b !== null && memberByBody.has(b);
  }).length;

  return (
    <StageOrganFrame
      runId={view.run ?? 'active'}
      goal={view.goal.goal}
      deliverable={view.deliverable}
      memberCount={organPaneCount || view.members.length}
      state={organState}
      headerRight={<StageProgressMeter doneWhen={view.doneWhen} progress={view.progress} compact />}
    >
      {(cardError || copilotError) && (
        <p role="status" className="border-b border-border bg-amber-500/10 px-2.5 py-1 text-xs text-foreground">
          {cardError ?? copilotError}
        </p>
      )}
      {view.needsYou.length > 0 && (
        <section aria-label="Needs you" data-stage-needs-deck className="shrink-0 space-y-2 border-b border-border bg-amber-500/5 px-2.5 py-2">
          <h3 className="text-xs font-medium text-foreground">Needs you</h3>
          {view.needsYou.map((ask) => (
            <StageNeedsYouCard
              key={ask.card ?? ask.seq}
              ask={ask}
              source={source ?? {
                runs: async () => ({ kind: 'unavailable' }),
                events: async () => ({ kind: 'unavailable' }),
                start: async () => ({ kind: 'unavailable' }),
                practice: async () => ({ kind: 'unavailable' }),
                startPractice: async () => ({ kind: 'unavailable' }),
                answer: async () => ({ kind: 'unavailable' }),
                notNow: async () => ({ kind: 'unavailable' }),
                cancel: async () => ({ kind: 'unavailable' }),
                preview: async () => ({ kind: 'unavailable' }),
              }}
              onSent={() => { setCardError(null); refresh(); }}
              onError={setCardError}
            />
          ))}
        </section>
      )}
      {paneGrid}
      {shelfPreview && (
        <div data-stage-artifact-preview={shelfPreview.path} className="flex shrink-0 items-start gap-2 border-t border-border bg-muted/20 px-2.5 py-1.5 text-xs">
          <span className="font-mono font-medium">{shelfPreview.path}</span>
          <pre className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">{shelfPreview.body}</pre>
          <button type="button" onClick={() => setShelfPreview(null)} className="text-[11px] text-muted-foreground hover:text-foreground">Close</button>
        </div>
      )}
      <StageResultsShelf items={view.shelf} onSelect={(item) => { void openShelfItem(item); }} />
    </StageOrganFrame>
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
            title={launcherFixLine(launcher) ?? `Run ${launcher.command || 'a shell'} here`}
            className={`flex w-full items-center gap-2 rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted ${launcher.id === defaultId ? 'border-primary/60 bg-primary/5' : 'border-border bg-background'} disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-background`}
          >
            <kbd className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{launcher.key}</kbd>
            <span className="font-medium">{launcher.label}</span>
            {launcher.command && <span className="font-mono text-xs text-muted-foreground">{launcher.command}</span>}
            {launcher.id === defaultId && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">⏎ default</span>}
            {!launcher.installed && <span className="ml-auto truncate text-[11px] text-muted-foreground">Not installed</span>}
            {launcher.installed && launcher.signedIn === false && (
              <span className="ml-auto truncate text-[11px] text-amber-600" data-terminal-launcher-signed-out>{launcherFixLine(launcher)}</span>
            )}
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
