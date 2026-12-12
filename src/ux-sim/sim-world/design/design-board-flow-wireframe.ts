// DESIGN-BOARD-FLOW-WIREFRAME (ED3 · ELANOUS-DESIGN.md §3) — the Board's proof scene.
//
// Real driver: a synthetic board (3 steps ↔ 3 frames) goes in through the product entrypoint `handleDesignBoardEvent`
// (`design.board.flow.requested`) into a throw-away project's `.elanous/design/boards/`, is reopened from disk with
// `createDesignStore().loadBoard`, and is laid out and clicked with the same functions the board screen
// (`apps/pwa/src/components/design/DesignBoardView.tsx`) calls — `boardFlowLayout` · `linkedPair` · `canvasHref` ·
// `createBoardEditSession`. The seed picks the flow titles and the stored order of steps and frames.
//
//   C1 / U1 — 3 columns linked both ways · the second frame's click target is the canvas editor on that frame id.
//   E1      — a step with no frame gets the «make a wireframe» slot · a frame with no step lands in «Unassigned».
//   retry   — «make a wireframe» whose first save fails: the new frame does not open while unsaved, «retry» stores it,
//             one step and one frame each, links intact, then it opens.
// Steps run through `createBoardEditSession` — the object DesignBoardView renders — so clicks and saves take the
// screen's own path; React only paints it.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addLinkedStepAndFrame,
  createDesignBoard,
  DESIGN_DEVICE_SPECS,
  type DesignBoard,
  type DesignFrame,
} from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../../apps/desktop/src/design/design-store.js';
import {
  boardFlowLayout,
  canvasHref,
  createBoardEditSession,
  linkedPair,
} from '../../../../apps/pwa/src/lib/design/board-flow-view.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const CELL = 'DESIGN-BOARD-FLOW-WIREFRAME';

const FLOWS: readonly (readonly [string, string, string])[] = [
  ['Landing', 'Sign up', 'Payment'],
  ['랜딩', '가입', '결제 정보'],
  ['Search', 'Detail', 'Checkout'],
];

function frameFor(id: string, title: string): Omit<DesignFrame, 'stepId'> {
  const spec = DESIGN_DEVICE_SPECS.mobile;
  return {
    id, title, device: spec.device, width: spec.width, height: spec.height,
    layers: [
      { id: `${id}-field`, name: 'Field', kind: 'input', tokenRefs: { fill: '--muted' }, dataEl: `design.sim.${id}.field` },
      { id: `${id}-go`, name: 'Primary', kind: 'button', tokenRefs: { fill: '--primary' }, dataEl: `design.sim.${id}.go` },
    ],
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Board with 3 steps ↔ 3 frames built through the model's own `addLinkedStepAndFrame`; stored order is shuffled. */
function syntheticBoard(ctx: Pick<SimWorldScenarioContext, 'random'>, at: string): DesignBoard {
  const titles = FLOWS[Math.floor(ctx.random() * FLOWS.length)]!;
  let board = createDesignBoard({ id: 'sim-board', projectId: 'sim-project', title: 'Sim flow', activeDevice: 'mobile', updatedAt: at });
  // Added last step first: the model refuses a nextStepId that does not exist yet.
  for (let i = titles.length - 1; i >= 0; i--) {
    const title = titles[i]!;
    board = addLinkedStepAndFrame(board, {
      step: { id: `s${i + 1}`, title, kind: 'screen', nextStepIds: i < titles.length - 1 ? [`s${i + 2}`] : [] },
      frame: frameFor(`f${i + 1}`, `${title} screen`),
      updatedAt: at,
    });
  }
  return { ...board, steps: shuffled(board.steps, ctx.random), frames: shuffled(board.frames, ctx.random) };
}

export interface BoardFlowObservation {
  readonly columns: readonly { step: string; frame: string | null; frameBack: string | null }[];
  readonly secondClickHref: string | null;
  readonly selectionFromSecondFrame: { stepId: string | null; frameId: string | null };
  readonly makeSlots: readonly string[];
  readonly unassigned: readonly string[];
  readonly retry: { failedOnce: boolean; blockedWhileUnsaved: boolean; openedAfterSave: boolean; steps: number; frames: number; uniqueFrames: number; linkedBothWays: boolean };
}

export async function runDesignBoardFlowScene(
  ctx: Pick<SimWorldScenarioContext, 'seed' | 'recorder' | 'random'>,
): Promise<SimWorldScenarioOutcome & { readonly observation?: BoardFlowObservation }> {
  const projectRoot = mkdtempSync(join(tmpdir(), 'sim-design-board-'));
  const at = '2026-12-12T00:00:00.000Z';
  try {
    // C1 / U1 — save through the product event, reopen from disk, lay out, click the second frame.
    const board = syntheticBoard(ctx, at);
    handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, board, now: at });
    const store = createDesignStore({ projectRoot, now: () => at });
    const reopened = store.loadBoard(board.id);
    if (!reopened) return { ok: false, reason: 'saved board did not reopen', diff: `loadBoard(${board.id}) = null` };
    const layout = boardFlowLayout(reopened);
    const framesById = new Map(reopened.frames.map((f) => [f.id, f]));
    const columns = layout.columns.map(({ step, frame }) => ({
      step: step.id,
      frame: frame?.id ?? null,
      frameBack: frame ? framesById.get(frame.id)?.stepId ?? null : null,
    }));
    // The board screen's edit session (what DesignBoardView renders) on the reopened board: the click goes through
    // `clickFrame` and the navigation target is what the page would push.
    const navigated: string[] = [];
    const viewer = createBoardEditSession({
      board: reopened,
      save: async (b) => store.saveBoard(b),
      open: (frameId) => navigated.push(canvasHref(reopened.id, frameId)),
      now: () => at,
    });
    const second = layout.columns[1]?.frame ?? null;
    const clickResult = second ? viewer.clickFrame(second.id) : 'unknown-frame';
    const secondClickHref = navigated[0] ?? null;
    const selectionFromSecondFrame = linkedPair(reopened, viewer.getState().selection);

    // E1 — a step with no frame and a frame with no step, saved and reopened.
    const withEdges: DesignBoard = {
      ...reopened,
      steps: [...reopened.steps.map((s) => (s.id === 's3' ? { ...s, nextStepIds: ['s4'] } : s)),
        { id: 's4', title: 'Done', kind: 'screen', frameId: null, nextStepIds: [] }],
      frames: [...reopened.frames, { ...frameFor('loose', 'Loose screen'), stepId: null }],
    };
    store.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'save-board', board: withEdges } });
    const edged = boardFlowLayout(store.loadBoard(board.id)!);
    const makeSlots = edged.columns.filter((c) => c.frame === null).map((c) => c.step.id);
    const unassigned = edged.unassigned.map((f) => f.id);

    // retry — the screen's «make a wireframe» through the edit session: the store write fails once, the frame does not
    // open while unsaved, «retry» stores the same draft, a second press adds nothing, then the frame opens.
    let failNext = true;
    let failedOnce = false;
    const opened: string[] = [];
    const editor = createBoardEditSession({
      board: store.loadBoard(board.id)!,
      save: async (b) => {
        if (failNext) { failNext = false; failedOnce = true; throw new Error('synthetic save failure'); }
        return store.saveBoard(b);
      },
      open: (frameId) => opened.push(frameId),
      now: () => at,
    });
    await editor.makeWireframe('s4');
    const newFrame = editor.getState().board.steps.find((s) => s.id === 's4')?.frameId ?? '';
    const blockedWhileUnsaved = editor.clickFrame(newFrame) === 'blocked-unsaved';
    await editor.retry();
    await editor.makeWireframe('s4');
    const openedAfterSave = editor.clickFrame(newFrame) === 'opened' && opened.join() === newFrame;
    const after = store.loadBoard(board.id)!;
    const frameIds = after.frames.map((f) => f.id);
    const retry = {
      failedOnce,
      blockedWhileUnsaved,
      openedAfterSave,
      steps: after.steps.length,
      frames: after.frames.length,
      uniqueFrames: new Set(frameIds).size,
      linkedBothWays: after.steps.every((s) => s.frameId === null || after.frames.find((f) => f.id === s.frameId)?.stepId === s.id),
    };

    const observation: BoardFlowObservation = { columns, secondClickHref, selectionFromSecondFrame, makeSlots, unassigned, retry };
    ctx.recorder.event('design.board-flow', {
      cell: CELL, seed: ctx.seed, storedOrder: board.steps.map((s) => s.id), columns: columns.map((c) => c.step),
      secondClickHref, makeSlots, unassigned, retry,
    });

    const expectedColumns = [
      { step: 's1', frame: 'f1', frameBack: 's1' },
      { step: 's2', frame: 'f2', frameBack: 's2' },
      { step: 's3', frame: 'f3', frameBack: 's3' },
    ];
    const failures: string[] = [];
    if (JSON.stringify(columns) !== JSON.stringify(expectedColumns)) failures.push(`columns ${JSON.stringify(columns)}`);
    if (clickResult !== 'opened' || secondClickHref !== `/design/canvas?board=${board.id}&frame=f2`) failures.push(`second frame ${clickResult} → ${secondClickHref}`);
    if (selectionFromSecondFrame.stepId !== 's2' || selectionFromSecondFrame.frameId !== 'f2') failures.push(`selection ${JSON.stringify(selectionFromSecondFrame)}`);
    if (JSON.stringify(makeSlots) !== '["s4"]') failures.push(`make-wireframe slots ${JSON.stringify(makeSlots)}`);
    if (JSON.stringify(unassigned) !== '["loose"]') failures.push(`unassigned ${JSON.stringify(unassigned)}`);
    if (!retry.failedOnce || !retry.blockedWhileUnsaved || !retry.openedAfterSave || retry.steps !== 4 || retry.frames !== 5 || retry.uniqueFrames !== 5 || !retry.linkedBothWays)
      failures.push(`retry ${JSON.stringify(retry)}`);
    if (after.steps.find((s) => s.id === 's4')?.frameId !== 's4-frame') failures.push('s4 not linked to its wireframe after retry');

    return failures.length === 0
      ? { ok: true, observation }
      : { ok: false, reason: failures[0]!, diff: failures.join('\n'), observation };
  } finally {
    rmSync(projectRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-BOARD-FLOW-WIREFRAME',
  title: 'Board flow steps ↔ wireframes both ways · frame click opens the canvas on that frame',
  async run(ctx) {
    const result = await runDesignBoardFlowScene(ctx);
    return result.ok ? { ok: true } : { ok: false, reason: result.reason, diff: result.diff };
  },
}];
