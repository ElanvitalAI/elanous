// DESIGN-MODEL-CORE-1 — Drive real board/step/frame model transitions across device switches and round-trip serialization.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  addLinkedStepAndFrame,
  collectFrameComponentIds,
  collectFrameTokenRefs,
  createDesignBoard,
  DESIGN_DEVICE_SPECS,
  linkStepAndFrame,
  validateDesignBoard,
} from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../../apps/desktop/src/design/design-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function rejection(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function runDesignModelRoundtrip(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let board = createDesignBoard({
    id: 'board-roundtrip',
    projectId: 'proj-sim',
    title: 'Design Model Roundtrip',
    activeDevice: 'web',
    themeTokens: {
      '--accent': '#1d4ed8',
      '--surface': '#ffffff',
      '--text': '#111827',
    },
    components: {
      'comp-shell': { id: 'comp-shell', name: 'Shell', tokenRefs: ['--surface', '--text'] },
      'comp-cta': { id: 'comp-cta', name: 'Action', tokenRefs: ['--accent', '--surface'] },
    },
    updatedAt: '2026-12-08T12:00:00.000Z',
  });

  board = addLinkedStepAndFrame(board, {
    step: { id: 'step-a', title: 'Landing', kind: 'screen', nextStepIds: [] },
    frame: {
      id: 'frame-a',
      title: 'Landing Frame',
      device: 'web',
      width: DESIGN_DEVICE_SPECS.web.width,
      height: DESIGN_DEVICE_SPECS.web.height,
      layers: [
        {
          id: 'layer-a1',
          name: 'Shell',
          dataEl: 'design.landing.shell',
          kind: 'component',
          componentId: 'comp-shell',
          tokenRefs: { fill: '--surface', color: '--text' },
          children: [
            { id: 'layer-a2', name: 'CTA', kind: 'button', dataEl: 'design.landing.cta', componentId: 'comp-cta', tokenRefs: { fill: '--accent', color: '--surface' } },
          ],
        },
      ],
    },
  });
  board = addLinkedStepAndFrame(board, {
    step: { id: 'step-b', title: 'Checkout', kind: 'screen', nextStepIds: [] },
    frame: {
      id: 'frame-b',
      title: 'Checkout Frame',
      device: 'web',
      width: DESIGN_DEVICE_SPECS.web.width,
      height: DESIGN_DEVICE_SPECS.web.height,
      layers: [
        { id: 'layer-b1', name: 'CTA', kind: 'component', dataEl: 'design.checkout.cta', componentId: 'comp-cta', tokenRefs: { fill: '--accent' } },
      ],
    },
  });

  const relinked = linkStepAndFrame(board, 'step-a', 'frame-b', '2026-12-08T12:01:00.000Z');
  const restored = linkStepAndFrame(relinked, 'step-a', 'frame-a', '2026-12-08T12:02:00.000Z');
  const repaired = linkStepAndFrame(restored, 'step-b', 'frame-b', '2026-12-08T12:03:00.000Z');

  // The fake project stays inside the SimKit universe. All events run through the real store.
  const projectRoot = join(ctx.universeRoot, 'project');
  const event = { type: 'design.board.flow.requested', projectRoot, requireDefinedRefs: true } as const;
  const saved = handleDesignBoardEvent({ ...event, board: repaired });
  const mobile = handleDesignBoardEvent({
    ...event,
    mutation: { kind: 'switch-device', boardId: 'board-roundtrip', device: 'mobile', updatedAt: '2026-12-08T12:04:00.000Z' },
  });
  handleDesignBoardEvent({
    ...event,
    mutation: { kind: 'switch-device', boardId: 'board-roundtrip', device: 'desktop', updatedAt: '2026-12-08T12:05:00.000Z' },
  });
  const store = createDesignStore({ projectRoot });
  const reopened = store.loadBoard('board-roundtrip', { requireDefinedRefs: true });
  if (!reopened) return { ok: false, diff: 'The persisted board could not be reopened' };

  const beforeRejections = readFileSync(saved.boardPath, 'utf8');
  const emptyProjectReason = rejection(() => handleDesignBoardEvent({ ...event, projectRoot: '', board: repaired }));
  const missingBoardReason = rejection(() => handleDesignBoardEvent({
    ...event,
    mutation: { kind: 'switch-device', boardId: 'board-missing', device: 'desktop' },
  }));
  const missingFrameReason = rejection(() => handleDesignBoardEvent({
    ...event,
    mutation: { kind: 'switch-device', boardId: 'board-roundtrip', frameId: 'frame-missing', device: 'desktop' },
  }));
  const brokenCheck = validateDesignBoard({
    ...reopened,
    frames: reopened.frames.map((frame, index) => index === 0 ? { ...frame, stepId: 'step-missing' } : frame),
  });

  const actual = {
    mobileDevice: mobile.board.activeDevice,
    mobileFrames: mobile.board.frames.map(({ device, width, height }) => [device, width, height]),
    activeDevice: reopened.activeDevice,
    desktopFrames: reopened.frames.map(({ device, width, height }) => [device, width, height]),
    updatedAt: reopened.updatedAt,
    stepLinks: reopened.steps.map(({ id, frameId }) => [id, frameId]),
    frameLinks: reopened.frames.map(({ id, stepId }) => [id, stepId]),
    tokenRefs: reopened.frames.map(collectFrameTokenRefs),
    componentIds: reopened.frames.map(collectFrameComponentIds),
    brokenRejected: !brokenCheck.ok,
    emptyProjectReason,
    missingBoardReason,
    missingFrameReason,
    rejectionChangedBoard: beforeRejections !== readFileSync(saved.boardPath, 'utf8'),
    boardFiles: readdirSync(store.boardsDir).sort(),
  };
  const expected = {
    mobileDevice: 'mobile',
    mobileFrames: [['mobile', 390, 844], ['mobile', 390, 844]],
    activeDevice: 'desktop',
    desktopFrames: [['desktop', 1280, 800], ['desktop', 1280, 800]],
    updatedAt: '2026-12-08T12:05:00.000Z',
    stepLinks: [['step-a', 'frame-a'], ['step-b', 'frame-b']],
    frameLinks: [['frame-a', 'step-a'], ['frame-b', 'step-b']],
    tokenRefs: [['--accent', '--surface', '--text'], ['--accent']],
    componentIds: [['comp-cta', 'comp-shell'], ['comp-cta']],
    brokenRejected: true,
    emptyProjectReason: 'design store requires a non-empty projectRoot',
    missingBoardReason: 'design board not found: board-missing',
    missingFrameReason: 'frame not found: frame-missing',
    rejectionChangedBoard: false,
    boardFiles: ['board-roundtrip.json'],
  };

  ctx.recorder.event('design-model:roundtrip', actual);
  if (!isDeepStrictEqual(actual, expected)) {
    return { ok: false, reason: 'design round-trip mismatch', diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}` };
  }
  ctx.recorder.event('simkit.metric', {
    steps_preserved: reopened.steps.length,
    frames_preserved: reopened.frames.length,
    token_refs_preserved: actual.tokenRefs.flat().length,
    component_ids_preserved: actual.componentIds.flat().length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-MODEL-CORE-ROUNDTRIP',
    title: 'Board links and frame identities survive device changes',
    run: runDesignModelRoundtrip,
  },
];
