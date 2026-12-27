'use client';

// DESIGN-BOARD-FLOW-WIREFRAME (ED3 · ELANOUS-DESIGN.md §3 · Figma xq2 24:135) — the Board: flow steps (→) and stickies
// on top, one wireframe per step below, linked both ways. Picking a step lights its frame and the other way round;
// clicking a frame opens the canvas editor (ED2) on that frame.
//
// Pure props: the page owns loading and saving (`onSave`) and navigation (`onOpenFrame`), so a test drives real
// clicks without a daemon. Layout and the «make a wireframe» edit come from `lib/design/board-flow-view.ts`, the same
// functions the SimKit scene `design/DESIGN-BOARD-FLOW-WIREFRAME` runs against `design-store`.
//
// Edges: a step with no frame shows a «make a wireframe» slot · frames no step points at sit in an «Unassigned» row.
// A failed save keeps the edited board and offers a retry that saves that same board — never a second frame. While an
// edit is unsaved a frame click only selects (the canvas reads the stored board). Arrows are real `nextStepIds` edges.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import type { DesignBoard, DesignFrame, DesignLayer } from '../../../../desktop/src/design/design-model';
import { findDesignLayer, layerPaint } from '../../../../desktop/src/design/layer-style-edit';
import {
  boardFlowLayout,
  canvasHref,
  createBoardEditSession,
  extraFlowTargets,
  hasFlowEdge,
  linkedPair,
  WIREFRAME_GAP_PX,
  WIREFRAME_OMITTED_PX,
  WIREFRAME_SHAPE_PX,
  wireframeSkeleton,
  type BoardEditSession,
  type BoardEditState,
} from '@/lib/design/board-flow-view';

const STRINGS = {
  ko: {
    flow: '플로우',
    wireframes: '와이어프레임',
    hint: '플로우 단계마다 와이어프레임이 이어져 있습니다 · 프레임을 누르면 캔버스에서 열립니다',
    makeWireframe: '와이어프레임 만들기',
    unassigned: '미배정',
    unassignedHint: '단계에 이어지지 않은 프레임',
    empty: '아직 플로우 단계가 없습니다.',
    saving: '저장 중…',
    saveFailed: '저장하지 못했습니다',
    retry: '다시 시도',
    openFrame: '캔버스에서 열기',
    saveFirst: '저장된 뒤에 캔버스에서 열 수 있습니다',
  },
  en: {
    flow: 'Flow',
    wireframes: 'Wireframes',
    hint: 'Each flow step links to a wireframe · click a frame to open it in Canvas',
    makeWireframe: 'Make a wireframe',
    unassigned: 'Unassigned',
    unassignedHint: 'Frames not linked to a step',
    empty: 'No flow steps yet.',
    saving: 'Saving…',
    saveFailed: 'Could not save',
    retry: 'Retry',
    openFrame: 'Open in Canvas',
    saveFirst: 'Save first — then the frame opens in Canvas',
  },
} as const;

export type DesignBoardLocale = keyof typeof STRINGS;

export interface DesignBoardViewProps {
  board: DesignBoard;
  /** Persist the board. Resolve with the stored board (or nothing); reject to show the retry bar. */
  onSave: (board: DesignBoard) => Promise<DesignBoard | void>;
  /** Open the canvas editor on this frame (the page navigates to `canvasHref(board.id, frameId)`). */
  onOpenFrame: (frameId: string) => void;
  locale?: DesignBoardLocale;
  /** Clock for `updatedAt` on edits — tests and scenes pin it. */
  now?: () => string;
  /** Prevent edits while another board mutation is in flight. */
  locked?: boolean;
  onBusyChange?: (busy: boolean) => void;
}

export function DesignBoardView({ board, onSave, onOpenFrame, locale = 'ko', now, locked = false, onBusyChange }: DesignBoardViewProps) {
  const t = STRINGS[locale] ?? STRINGS.ko;
  // Latest callbacks without rebuilding the session on every render.
  const saveRef = useRef(onSave);
  const openRef = useRef(onOpenFrame);
  useEffect(() => {
    saveRef.current = onSave;
    openRef.current = onOpenFrame;
  });
  const busyRef = useRef(onBusyChange);
  busyRef.current = onBusyChange;
  const sessionRef = useRef<BoardEditSession | null>(null);
  const [state, setState] = useState<BoardEditState | null>(null);
  if (sessionRef.current === null) {
    sessionRef.current = createBoardEditSession({
      board,
      save: (b) => saveRef.current(b),
      open: (frameId) => openRef.current(frameId),
      ...(now ? { now } : {}),
      onChange: (next) => { busyRef.current?.(next.saving || next.unsaved); setState(next); },
    });
  }
  const session = sessionRef.current;

  useEffect(() => {
    if (session.getState().board !== board) session.reset(board);
  }, [board, session]);

  const { board: draft, selection, saving, saveError, unsaved } = state ?? session.getState();
  useUnsavedEdit(unsaved || saving);
  const layout = boardFlowLayout(draft);
  const lit = linkedPair(draft, selection);
  const makeWireframe = (stepId: string) => { if (!locked) void session.makeWireframe(stepId); };
  const openFrame = (frameId: string) => { session.clickFrame(frameId); };

  return (
    <div data-el="design.board" data-board-id={draft.id} className="space-y-6">
      {saveError !== null && (
        <div
          role="alert"
          data-el="design.board.save-error"
          className="flex items-center justify-between gap-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm"
        >
          <span>{t.saveFailed} · {saveError}</span>
          <button
            type="button"
            data-el="design.board.retry"
            disabled={saving}
            onClick={() => void session.retry()}
            className="rounded-md border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
          >
            {t.retry}
          </button>
        </div>
      )}
      {saving && (
        <p role="status" data-el="design.board.saving" className="text-xs text-muted-foreground">{t.saving}</p>
      )}
      {unsaved && !saving && lit.frameId !== null && (
        <p role="status" data-el="design.board.save-first" className="text-xs text-muted-foreground">{t.saveFirst}</p>
      )}

      {layout.columns.length === 0 ? (
        <p data-el="design.board.empty" className="text-sm text-muted-foreground">{t.empty}</p>
      ) : (
        <div className="overflow-x-auto pb-2">
          <div
            className="grid gap-x-6 gap-y-4"
            style={{ gridTemplateColumns: layout.columns.map(({ frame }) => frame?.verification?.screenshot ? '20rem' : 'minmax(9rem, 12rem)').join(' ') }}
          >
            <ol data-el="design.board.flow" aria-label={t.flow} className="contents">
              {layout.columns.map(({ step }, i) => {
                const selected = lit.stepId === step.id;
                return (
                  <li key={step.id} className="relative flex flex-col gap-2">
                    <button
                      type="button"
                      data-el="design.board.step"
                      data-step-id={step.id}
                      data-linked-frame={step.frameId ?? ''}
                      aria-pressed={selected}
                      onClick={() => session.select({ kind: 'step', id: step.id })}
                      className={`flex h-16 items-center rounded-lg border bg-card px-4 text-left text-sm font-medium transition-colors ${selected ? 'border-primary ring-1 ring-primary' : 'hover:border-primary/50'}`}
                    >
                      {step.title}
                    </button>
                    {hasFlowEdge(step, layout.columns[i + 1]?.step) && (
                      <span aria-hidden data-el="design.board.edge" className="absolute -right-5 top-5 text-lg text-muted-foreground">→</span>
                    )}
                    {extraFlowTargets(draft, step, layout.columns[i + 1]?.step).map((target) => (
                      <span key={target.id} data-el="design.board.branch" data-to={target.id} className="text-[11px] text-muted-foreground">
                        → {target.title}
                      </span>
                    ))}
                    {(step.nextStepIds.length === 0 || step.completesFlow) && (
                      <label className="flex items-center gap-2 text-xs">
                        <input type="checkbox" data-el="design.board.completion" checked={step.completesFlow ?? false}
                          disabled={saving || locked}
                          onChange={(event) => void session.setCompletion(step.id, event.target.checked)} />
                        Flow completion
                      </label>
                    )}
                    {step.stickies?.map((note, n) => (
                      <p
                        key={n}
                        data-el="design.board.sticky"
                        className="rounded-md bg-accent px-2 py-1.5 text-xs text-accent-foreground"
                      >
                        {note}
                      </p>
                    ))}
                    {step.personaBlockers?.map((note) => (
                      <p key={note.personaId} data-el="design.board.sticky"
                        className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
                        {note.text}
                      </p>
                    ))}
                  </li>
                );
              })}
            </ol>

            <p className="text-xs text-muted-foreground" style={{ gridColumn: '1 / -1' }}>↓ {t.hint}</p>

            <ul data-el="design.board.wireframes" aria-label={t.wireframes} className="contents">
              {layout.columns.map(({ step, frame }) => (
                <li key={step.id} data-step-id={step.id}>
                  {frame ? (
                    <FrameCard
                      board={draft}
                      frame={frame}
                      selected={lit.frameId === frame.id}
                      label={t.openFrame}
                      onOpen={openFrame}
                    />
                  ) : (
                    <button
                      type="button"
                      data-el="design.board.make-wireframe"
                      data-step-id={step.id}
                      disabled={saving}
                      onClick={() => makeWireframe(step.id)}
                      className={`flex aspect-[9/16] w-full items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground disabled:opacity-50 ${lit.stepId === step.id ? 'border-primary' : ''}`}
                    >
                      + {t.makeWireframe}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {layout.unassigned.length > 0 && (
        <section data-el="design.board.unassigned" aria-label={t.unassigned} className="space-y-2">
          <h3 className="flex items-baseline gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t.unassigned}
            <span className="normal-case tracking-normal">{layout.unassigned.length} · {t.unassignedHint}</span>
          </h3>
          <ul className="flex gap-4 overflow-x-auto pb-2">
            {layout.unassigned.map((frame) => (
              <li key={frame.id} className={`${frame.verification?.screenshot ? 'w-80' : 'w-36'} shrink-0`}>
                <FrameCard
                  board={draft}
                  frame={frame}
                  selected={lit.frameId === frame.id}
                  label={t.openFrame}
                  onOpen={openFrame}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function FrameCard({
  board,
  frame,
  selected,
  label,
  onOpen,
}: {
  board: DesignBoard;
  frame: DesignFrame;
  selected: boolean;
  label: string;
  onOpen: (frameId: string) => void;
}) {
  return (
    <button
      type="button"
      data-el="design.board.frame"
      data-frame-id={frame.id}
      data-linked-step={frame.stepId ?? ''}
      data-href={canvasHref(board.id, frame.id)}
      aria-pressed={selected}
      aria-label={`${frame.title} · ${label}`}
      title={label}
      onClick={() => onOpen(frame.id)}
      className={`flex aspect-[9/16] w-full flex-col gap-1.5 rounded-lg border bg-card p-3 text-left transition-colors ${selected ? 'border-primary ring-1 ring-primary' : 'hover:border-primary/50'}`}
    >
      <span className="truncate text-[11px] text-muted-foreground">{frame.title}</span>
      {frame.verification?.cards.map(card => (
        <span key={card.dataEl} data-difference={card.dataEl} title={card.detail}
          className="rounded bg-amber-100 px-1 text-xs text-amber-950">{card.dataEl} · {card.detail}</span>
      ))}
      {frame.verification?.outside.map(id => (
        <span key={id} className="rounded bg-muted px-1 text-xs">{id} · Outside contract</span>
      ))}
      <span data-el="design.board.screen-comparison" className="grid min-h-0 flex-1 grid-cols-2 gap-2">
        <span className="flex min-w-0 flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">Mockup</span>
          <WireframeThumb board={board} frame={frame} />
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">Captured screen</span>
          {frame.verification?.screenshot
            ? <img data-el="design.board.screen-capture" src={frame.verification.screenshot}
                alt={`Captured screen for ${frame.title}`} title={`Run: ${frame.verification.runId}`}
                className="w-full rounded border object-contain" />
            : <span className="text-[10px] text-muted-foreground">Run a screen check to capture</span>}
        </span>
      </span>
    </button>
  );
}

/**
 * ED3 thumbnail: one shape per layer by kind, in the board's theme (grey while it has none), buttons as pills at the bottom (`wireframeSkeleton`). Heights and
 * gaps come from `WIREFRAME_SHAPE_PX` · `WIREFRAME_GAP_PX`, the same numbers the skeleton is budgeted with, so it fits
 * the smallest card whole — shapes never shrink or get clipped; layers that do not fit are counted («+N»).
 */
export function WireframeThumb({ board, frame }: { board: DesignBoard; frame: DesignFrame }) {
  const { body, actions, omitted } = wireframeSkeleton(frame);
  const page = board.themeTokens['--bg'];
  /** The colors the canvas draws the layer with; none without a theme. */
  const paint = (id: string, shape: string): CSSProperties => {
    const layer = page ? findDesignLayer(frame.layers, id) : undefined;
    if (!layer) return {};
    const { fill, color } = layerPaint(board, layer);
    if (shape === 'text') return { backgroundColor: color, opacity: 0.8 };
    return { ...(fill ? { backgroundColor: fill } : {}), ...(shape === 'action' ? {} : { borderColor: board.themeTokens['--border'] }) };
  };
  const highlight = (id: string) => {
    const target = findDesignLayer(frame.layers, id)?.dataEl;
    const card = frame.verification?.cards.find(card => card.dataEl === target);
    return card ? { 'data-screen-mismatch': target, title: card.detail,
      style: { outline: '2px solid #d97706', outlineOffset: '2px' } } : {};
  };
  const drawn = new Set([...body, ...actions].map(item => item.id));
  const containers: DesignLayer[] = [];
  const hidden: DesignLayer[] = [];
  const collect = (layers: readonly DesignLayer[]) => {
    for (const layer of layers) {
      if (layer.kind === 'container' && layer.children?.length) containers.push(layer);
      else if (!drawn.has(layer.id)) hidden.push(layer);
      if (layer.children?.length) collect(layer.children);
    }
  };
  collect(frame.layers);
  const markers = (layers: DesignLayer[]) => layers.filter(layer => layer.dataEl && frame.verification?.cards.some(card => card.dataEl === layer.dataEl))
    .map(layer => <span key={layer.id} {...highlight(layer.id)} className="mx-1 text-[10px]">{layer.name}</span>);
  const px = (shape: keyof typeof WIREFRAME_SHAPE_PX) => ({ height: `${WIREFRAME_SHAPE_PX[shape]}px` });
  return (
    <span aria-hidden data-el="design.board.thumb" className="flex min-h-0 flex-1 flex-col" style={{ gap: `${WIREFRAME_GAP_PX}px`,
      // The page color is drawn around the shapes: the card's height budget has no room for padding.
      ...(page ? { backgroundColor: page, boxShadow: `0 0 0 4px ${page}` } : {}) }}>
      {markers(containers)}
      {body.map((item) => (
        <span
          key={item.id}
          data-shape={item.shape}
          {...highlight(item.id)}
          style={{ ...px(item.shape), ...paint(item.id, item.shape), ...highlight(item.id).style }}
          className={`shrink-0 ${
            item.shape === 'text'
              ? 'w-2/3 rounded-sm bg-muted'
              : item.shape === 'field'
                ? 'rounded border bg-muted/60'
                : 'rounded border bg-muted'
          }`}
        />
      ))}
      {omitted > 0 && (
        <span
          data-part="omitted"
          style={{ height: `${WIREFRAME_OMITTED_PX}px`, ...(page ? { color: board.themeTokens['--fg'] } : {}) }}
          className="shrink-0 text-[10px] leading-none text-muted-foreground"
        >
          +{omitted}{markers(hidden)}
        </span>
      )}
      {actions.map((item, i) => (
        <span
          key={item.id}
          data-shape="action"
          {...highlight(item.id)}
          style={{ ...px('action'), ...paint(item.id, 'action'), ...highlight(item.id).style }}
          className={`${i === 0 ? 'mt-auto ' : ''}shrink-0 rounded-full bg-foreground`}
        />
      ))}
    </span>
  );
}
