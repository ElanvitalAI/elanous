// DESIGN-BOARD-FLOW-WIREFRAME (ED3 · ELANOUS-DESIGN.md §3) — what the board screen draws and where a frame click goes.
//
// Pure, no React and no fetch: the board screen (`components/design/DesignBoardView.tsx`) and the SimKit scene
// `design/DESIGN-BOARD-FLOW-WIREFRAME` call the same functions, so the scene proves the screen's layout and its click
// target on a board that really went through `design-store`.
//
// ⛔ No board model of its own — the data contract is `apps/desktop/src/design/design-model.ts` (steps ↔ frames are a
//    1:1 bidirectional link there). This file only reads it and, for «make a wireframe», uses `linkStepAndFrame`.

import {
  DESIGN_DEVICE_SPECS,
  linkStepAndFrame,
  validateDesignBoard,
  type DesignBoard,
  type DesignFlowStep,
  type DesignFrame,
  type DesignLayer,
} from '../../../../../src/design/design-model';
import { withProject } from './design-project';
import { themeRefsFor } from '../../../../../src/design/theme-refs';

/** One column of the board: a flow step on top, its wireframe (or the «make a wireframe» slot) below. */
export interface BoardFlowColumn {
  readonly step: DesignFlowStep;
  readonly frame: DesignFrame | null;
}

export interface BoardFlowLayout {
  /** Steps in flow order (follows `nextStepIds` from the entry steps; unreachable steps keep their stored order). */
  readonly columns: readonly BoardFlowColumn[];
  /** Frames no step points at — the «unassigned» row. */
  readonly unassigned: readonly DesignFrame[];
}

export type BoardSelection = { readonly kind: 'step' | 'frame'; readonly id: string } | null;

/** Lay a board out as ED3 draws it: flow on top ↔ wireframes below, plus the unassigned frames. */
export function boardFlowLayout(board: DesignBoard): BoardFlowLayout {
  const byId = new Map(board.steps.map((s) => [s.id, s]));
  const referenced = new Set(board.steps.flatMap((s) => s.nextStepIds));
  const ordered: DesignFlowStep[] = [];
  const seen = new Set<string>();
  const walk = (step: DesignFlowStep) => {
    if (seen.has(step.id)) return;
    seen.add(step.id);
    ordered.push(step);
    for (const nextId of step.nextStepIds) {
      const next = byId.get(nextId);
      if (next) walk(next);
    }
  };
  for (const step of board.steps) if (!referenced.has(step.id)) walk(step);
  for (const step of board.steps) walk(step);

  const frames = new Map(board.frames.map((f) => [f.id, f]));
  const columns = ordered.map((step) => ({ step, frame: step.frameId ? frames.get(step.frameId) ?? null : null }));
  const linked = new Set(columns.flatMap((c) => (c.frame ? [c.frame.id] : [])));
  const unassigned = board.frames.filter((f) => !linked.has(f.id));
  return { columns, unassigned };
}

/** Both ends of a selection: picking a step lights its frame and the other way round. */
export function linkedPair(board: DesignBoard, selection: BoardSelection): { stepId: string | null; frameId: string | null } {
  if (!selection) return { stepId: null, frameId: null };
  if (selection.kind === 'step') {
    const step = board.steps.find((s) => s.id === selection.id);
    return { stepId: step?.id ?? null, frameId: step?.frameId ?? null };
  }
  const frame = board.frames.find((f) => f.id === selection.id);
  return { stepId: frame?.stepId ?? null, frameId: frame?.id ?? null };
}

/** Where a frame click goes: the canvas editor (ED2) opened on that frame. Static export → query, not a segment. */
export function canvasHref(boardId: string, frameId: string, projectId?: string): string {
  return withProject(`/design/canvas?board=${encodeURIComponent(boardId)}&frame=${encodeURIComponent(frameId)}`, projectId);
}

/**
 * The frame id «make a wireframe» gives a step: `<step>-frame`, or `<step>-frame-2`, `-3`… when a frame already uses
 * that id — an existing screen is never taken over. A retry cannot mint a second frame because the step already
 * points at the first one (`withWireframeForStep` returns early).
 */
export function wireframeIdForStep(board: DesignBoard, stepId: string): string {
  const taken = new Set(board.frames.map((f) => f.id));
  const base = `${stepId}-frame`;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

function skeletonLayers(frameId: string): DesignLayer[] {
  const field = (n: number): DesignLayer => ({
    id: `${frameId}-field-${n}`,
    name: `Field ${n}`,
    kind: 'input',
    tokenRefs: themeRefsFor('input'),
    dataEl: `design.wireframe.${frameId}.field-${n}`,
  });
  return [
    {
      id: `${frameId}-title`,
      name: 'Title',
      kind: 'text',
      tokenRefs: themeRefsFor('text'),
      dataEl: `design.wireframe.${frameId}.title`,
    },
    field(1),
    field(2),
    field(3),
    {
      id: `${frameId}-primary`,
      name: 'Primary action',
      kind: 'button',
      tokenRefs: themeRefsFor('button'),
      dataEl: `design.wireframe.${frameId}.primary`,
    },
  ];
}

/**
 * «Make a wireframe» for a step without one: adds a skeleton frame sized for the board's device and links it both ways.
 * Idempotent — a step that already has a frame returns the board unchanged, so running it again (a retry after a
 * failed save, a second press) never adds a second frame. Never reuses another frame's id. Throws on an unknown step.
 */
export function withWireframeForStep(board: DesignBoard, stepId: string, updatedAt: string = board.updatedAt): DesignBoard {
  const step = board.steps.find((s) => s.id === stepId);
  if (!step) throw new Error(`step not found: ${stepId}`);
  if (step.frameId) return board;
  const frameId = wireframeIdForStep(board, stepId);
  const spec = DESIGN_DEVICE_SPECS[board.activeDevice];
  const frame: DesignFrame = {
    id: frameId,
    title: step.title,
    stepId: null,
    device: spec.device,
    width: spec.width,
    height: spec.height,
    layers: skeletonLayers(frameId),
  };
  const next = linkStepAndFrame({ ...board, frames: [...board.frames, frame] }, stepId, frameId, updatedAt);
  const checked = validateDesignBoard(next);
  if (!checked.ok) throw new Error(`invalid wireframe for ${stepId}: ${checked.errors.join('; ')}`);
  // Validation normalizes the model but strips the API's optimistic-concurrency revision.
  // Preserve the original wire metadata when returning the validated edit.
  return { ...board, ...checked.board };
}

export type WireframeShape = 'text' | 'field' | 'block' | 'action';

/** Drawn height of each thumbnail shape (px) and the gap between shapes — the screen draws with these numbers. */
export const WIREFRAME_SHAPE_PX: Readonly<Record<WireframeShape, number>> = { text: 8, field: 20, block: 32, action: 24 };
export const WIREFRAME_GAP_PX = 6;
/** Height of the «+N» line under a cut skeleton. */
export const WIREFRAME_OMITTED_PX = 10;
/**
 * Height a thumbnail may fill: the narrowest board card (9rem wide · 9:16 → 256px tall) less its padding (24),
 * frame title (16) and the gap under it (6) = 210, rounded down for borders.
 */
export const WIREFRAME_BUDGET_PX = 200;

export interface WireframeSkeleton {
  /** Body shapes top to bottom (text line · input box · image/component block). */
  readonly body: readonly { readonly id: string; readonly shape: Exclude<WireframeShape, 'action'> }[];
  /** Buttons, drawn as pills at the bottom of the thumbnail (ED3). */
  readonly actions: readonly { readonly id: string; readonly shape: 'action' }[];
  /** Layers the thumbnail had no room for. */
  readonly omitted: number;
}

/** Height the skeleton takes when drawn: shapes plus the gaps between them. */
export function wireframeSkeletonHeight(skeleton: Pick<WireframeSkeleton, 'body' | 'actions'>): number {
  const shapes = [...skeleton.body, ...skeleton.actions];
  if (shapes.length === 0) return 0;
  return shapes.reduce((sum, s) => sum + WIREFRAME_SHAPE_PX[s.shape], 0) + WIREFRAME_GAP_PX * (shapes.length - 1);
}

/**
 * A frame thumbnail's skeleton, as ED3 draws it: the whole layer tree read depth-first, one grey shape per layer by
 * kind (text = thin line · input = boxed field · image/component/empty container = block), buttons as pills at the
 * bottom. Containers with children are not drawn themselves — their children are. At most `maxBody` body shapes and
 * `maxActions` pills, taken in order while they fit `budgetPx` together with the «+N» line (buttons first), so the
 * drawn skeleton never overflows the smallest card — nothing is squashed or clipped; the rest is counted in `omitted`.
 */
export function wireframeSkeleton(
  frame: DesignFrame,
  budgetPx = WIREFRAME_BUDGET_PX,
  maxActions = 2,
  maxBody = 6,
): WireframeSkeleton {
  const bodyLayers: { id: string; shape: Exclude<WireframeShape, 'action'> }[] = [];
  const actionLayers: { id: string; shape: 'action' }[] = [];
  const visit = (layers: readonly DesignLayer[]) => {
    for (const layer of layers) {
      if (layer.kind === 'container' && layer.children?.length) {
        visit(layer.children);
        continue;
      }
      if (layer.kind === 'button') actionLayers.push({ id: layer.id, shape: 'action' });
      else bodyLayers.push({ id: layer.id, shape: layer.kind === 'text' ? 'text' : layer.kind === 'input' ? 'field' : 'block' });
      if (layer.children?.length) visit(layer.children);
    }
  };
  visit(frame.layers);

  const actions: { id: string; shape: 'action' }[] = [];
  for (const a of actionLayers.slice(0, maxActions)) {
    if (wireframeSkeletonHeight({ body: [], actions: [...actions, a] }) > budgetPx) break;
    actions.push(a);
  }
  const body: { id: string; shape: Exclude<WireframeShape, 'action'> }[] = [];
  for (const b of bodyLayers.slice(0, maxBody)) {
    if (wireframeSkeletonHeight({ body: [...body, b], actions }) > budgetPx) break;
    body.push(b);
  }
  const total = bodyLayers.length + actionLayers.length;
  // The «+N» line takes room too: drop body shapes until it fits alongside them.
  while (body.length > 0 && total > body.length + actions.length
    && wireframeSkeletonHeight({ body, actions }) + WIREFRAME_GAP_PX + WIREFRAME_OMITTED_PX > budgetPx) body.pop();
  return { body, actions, omitted: total - body.length - actions.length };
}

/** The flow edge between two neighbouring columns — drawn only when `from.nextStepIds` really names `to`. */
export function hasFlowEdge(from: DesignFlowStep, to: DesignFlowStep | undefined): boolean {
  return to !== undefined && from.nextStepIds.includes(to.id);
}

/** Edges a column's arrow does not show (branches, jumps back): drawn as «→ title» under the step. */
export function extraFlowTargets(board: DesignBoard, step: DesignFlowStep, neighbour: DesignFlowStep | undefined): DesignFlowStep[] {
  const byId = new Map(board.steps.map((s) => [s.id, s]));
  return step.nextStepIds
    .filter((id) => id !== neighbour?.id)
    .flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

// ── Edit session ─────────────────────────────────────────────────────────────────────────────────────────────────
// The board screen's behaviour without React: selection, «make a wireframe», save, retry, and the frame click.
// `DesignBoardView` renders its state; the SimKit scene drives the same object against `design-store`.

export interface BoardEditState {
  /** What the screen shows — may hold an edit that is not stored yet. */
  readonly board: DesignBoard;
  readonly selection: BoardSelection;
  readonly saving: boolean;
  readonly saveError: string | null;
  /** True while `board` holds an edit the store has not accepted (saving, or the save failed). */
  readonly unsaved: boolean;
}

export type FrameClickResult = 'opened' | 'blocked-unsaved' | 'unknown-frame';

export interface BoardEditSession {
  getState(): BoardEditState;
  /** A new board from outside (reload): drops the draft and any error. */
  reset(board: DesignBoard): void;
  select(selection: BoardSelection): void;
  /**
   * Frame click: selects it and, when nothing is unsaved, opens the canvas on it. While an edit is unsaved the click
   * only selects — the canvas reads the stored board, so opening would lose the edit and miss a new frame.
   */
  clickFrame(frameId: string): FrameClickResult;
  setCompletion(stepId: string, completesFlow: boolean): Promise<void>;
  makeWireframe(stepId: string): Promise<void>;
  /** Save the same draft again (after a failure). */
  retry(): Promise<void>;
}

export function createBoardEditSession(opts: {
  readonly board: DesignBoard;
  readonly save: (board: DesignBoard) => Promise<DesignBoard | void>;
  readonly open: (frameId: string) => void;
  readonly now?: () => string;
  readonly onChange?: (state: BoardEditState) => void;
}): BoardEditSession {
  let state: BoardEditState = { board: opts.board, selection: null, saving: false, saveError: null, unsaved: false };
  const set = (patch: Partial<BoardEditState>) => {
    state = { ...state, ...patch };
    opts.onChange?.(state);
  };
  const persist = async (board: DesignBoard) => {
    set({ board, saving: true, saveError: null, unsaved: true });
    try {
      const stored = await opts.save(board);
      set({ board: stored ?? board, saving: false, unsaved: false });
    } catch (error) {
      set({ saving: false, saveError: error instanceof Error ? error.message : String(error) });
    }
  };
  return {
    getState: () => state,
    reset(board) {
      set({ board, saving: false, saveError: null, unsaved: false });
    },
    select(selection) {
      set({ selection });
    },
    clickFrame(frameId) {
      if (!state.board.frames.some((f) => f.id === frameId)) return 'unknown-frame';
      set({ selection: { kind: 'frame', id: frameId } });
      if (state.unsaved) return 'blocked-unsaved';
      opts.open(frameId);
      return 'opened';
    },
    async setCompletion(stepId, completesFlow) {
      if (state.saving) return;
      await persist({
        ...state.board,
        updatedAt: opts.now ? opts.now() : new Date().toISOString(),
        steps: state.board.steps.map((step) => step.id === stepId ? { ...step, completesFlow } : step),
      });
    },
    async makeWireframe(stepId) {
      if (state.saving) return;
      const next = withWireframeForStep(state.board, stepId, opts.now ? opts.now() : new Date().toISOString());
      set({ selection: { kind: 'step', id: stepId } });
      if (next === state.board && !state.unsaved) return;
      await persist(next);
    },
    async retry() {
      if (state.saving || !state.unsaved) return;
      await persist(state.board);
    },
  };
}
