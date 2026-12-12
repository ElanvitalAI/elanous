// DESIGN-MODEL-CORE-2 — Synthetic design event persists a board through the exported entry point.
// DESIGN-MODEL-CORE-4 — a failed write (save-gate rejection and an injected file-boundary failure) followed by a retry
// of the identical mutation leaves no duplicate frames or orphan links.
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  createDesignBoard,
  DESIGN_DEVICE_SPECS,
  type DesignBoard,
} from '../../../../apps/desktop/src/design/design-model.js';
import {
  createDesignStore,
  handleDesignBoardEvent,
} from '../../../../apps/desktop/src/design/design-store.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

function duplicates(ids: readonly string[]): string[] {
  return ids.filter((id, i) => ids.indexOf(id) !== i);
}

/** Step→frame, frame→step and step→next links that point at nothing (independent of the model's own validator). */
function orphanLinks(board: DesignBoard | null): string[] {
  if (!board) return ['board-missing'];
  const stepIds = new Set(board.steps.map((s) => s.id));
  const frameIds = new Set(board.frames.map((f) => f.id));
  const orphans: string[] = [];
  for (const step of board.steps) {
    if (step.frameId != null && !frameIds.has(step.frameId)) orphans.push(`step:${step.id}->frame:${step.frameId}`);
    for (const next of step.nextStepIds) if (!stepIds.has(next)) orphans.push(`step:${step.id}->next:${next}`);
  }
  for (const frame of board.frames) {
    if (frame.stepId != null && !stepIds.has(frame.stepId)) orphans.push(`frame:${frame.id}->step:${frame.stepId}`);
  }
  return orphans;
}

export const simWorldScenarios = [
  {
    id: 'DESIGN-MODEL-CORE-EVENT',
    title: 'Synthetic design event persists a board through the exported entry point',
    async run(ctx) {
      const projectA = join(ctx.universeRoot, 'project-a');
      const projectB = join(ctx.universeRoot, 'project-b');
      mkdirSync(projectA, { recursive: true });
      mkdirSync(projectB, { recursive: true });

      const initialBoard = createDesignBoard({
        id: 'board-sim-flow',
        projectId: 'proj-sim-a',
        title: 'Onboarding Flow',
        activeDevice: 'web',
        themeTokens: {
          '--accent': '#1d4ed8',
          '--surface': '#ffffff',
          '--text': '#0f172a',
        },
        components: {
          'comp-cta': { id: 'comp-cta', name: 'CTA Button', tokenRefs: ['--accent', '--surface'] },
        },
        steps: [
          { id: 'step-welcome', title: 'Welcome', kind: 'screen', frameId: 'frame-welcome', nextStepIds: [] },
        ],
        frames: [
          {
            id: 'frame-welcome',
            title: 'Welcome Frame',
            stepId: 'step-welcome',
            device: 'web',
            width: DESIGN_DEVICE_SPECS.web.width,
            height: DESIGN_DEVICE_SPECS.web.height,
            layers: [
              {
                id: 'layer-start',
                name: 'Start CTA',
                kind: 'button',
                componentId: 'comp-cta',
                tokenRefs: { fill: '--accent', foreground: '--surface' },
                dataEl: 'welcome-start',
              },
            ],
          },
        ],
        updatedAt: '2026-12-09T00:00:00.000Z',
      });

      const created = handleDesignBoardEvent({
        type: 'design.board.flow.requested',
        projectRoot: projectA,
        board: initialBoard,
        requireDefinedRefs: true,
        now: '2026-12-09T01:00:00.000Z',
      });

      // DESIGN-MODEL-CORE-4 — the desktop frame's interactive layer carries a stable data-el
      // (DESKTOP-DATA-EL-IDS · design-store saveBoard runs lintDataElBoard on desktop frames).
      const setupMutation = (dataEl: string | undefined) => ({
        kind: 'add-linked-step' as const,
        boardId: 'board-sim-flow',
        step: { id: 'step-setup', title: 'Setup', kind: 'action' as const, nextStepIds: [] },
        frame: {
          id: 'frame-setup',
          title: 'Setup Frame',
          device: 'desktop' as const,
          width: DESIGN_DEVICE_SPECS.desktop.width,
          height: DESIGN_DEVICE_SPECS.desktop.height,
          layers: [
            {
              id: 'layer-finish',
              name: 'Finish Button',
              kind: 'component' as const,
              componentId: 'comp-cta',
              tokenRefs: { fill: '--accent', text: '--text' },
              ...(dataEl === undefined ? {} : { dataEl }),
            },
          ],
        },
        updatedAt: '2026-12-09T01:10:00.000Z',
      });

      // Write failure through the real store entry point: the first attempt is rejected by the
      // save gate (missing data-el) and must leave the persisted board untouched.
      let failedWriteReason = '';
      try {
        handleDesignBoardEvent({
          type: 'design.board.flow.requested',
          projectRoot: projectA,
          mutation: setupMutation(undefined),
          requireDefinedRefs: true,
        });
      } catch (err) {
        failedWriteReason = err instanceof Error ? err.message : String(err);
      }
      const afterFailedWrite = createDesignStore({ projectRoot: projectA }).loadBoard('board-sim-flow', { requireDefinedRefs: true });

      // Real write failure at the store's file boundary: the boards directory refuses new files, so the
      // atomic write of the valid mutation fails. The identical mutation is then retried once the disk is writable.
      const boardsDir = join(projectA, '.elanous', 'design', 'boards');
      const validMutation = setupMutation('design.setup.finish');
      // The failure must come from the file write itself (a permission error on a path inside the boards dir) —
      // any other exception, or no exception at all (e.g. a root user ignoring the mode), fails the scene.
      let injectedWriteError: string | null = null;
      chmodSync(boardsDir, 0o500);
      try {
        handleDesignBoardEvent({
          type: 'design.board.flow.requested',
          projectRoot: projectA,
          mutation: validMutation,
          requireDefinedRefs: true,
        });
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        const atWriteBoundary = (e.code === 'EACCES' || e.code === 'EPERM') && typeof e.path === 'string' && e.path.startsWith(boardsDir);
        injectedWriteError = atWriteBoundary ? e.code! : `unexpected: ${e.code ?? ''} ${e.message}`;
      } finally {
        chmodSync(boardsDir, 0o700);
      }
      const injectedWriteFailed = injectedWriteError === 'EACCES' || injectedWriteError === 'EPERM';
      const afterInjectedFailure = createDesignStore({ projectRoot: projectA }).loadBoard('board-sim-flow', { requireDefinedRefs: true });

      // Retry the identical mutation — it must land exactly once.
      const updated = handleDesignBoardEvent({
        type: 'design.board.flow.requested',
        projectRoot: projectA,
        mutation: validMutation,
        requireDefinedRefs: true,
      });
      const rejectedInputs = [
        { projectRoot: '', mutation: validMutation },
        { projectRoot: projectA, mutation: { ...validMutation, boardId: 'missing-board' } },
      ].map(({ projectRoot, mutation }) => {
        try {
          handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, mutation });
          return null;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      const boardFiles = readdirSync(boardsDir).sort();
      const strayTempFiles = boardFiles.filter((name) => name.endsWith('.tmp'));

      const freshStoreA = createDesignStore({ projectRoot: projectA });
      const reopened = freshStoreA.loadBoard('board-sim-flow', { requireDefinedRefs: true });
      const listedA = freshStoreA.listBoards();
      const isolatedB = createDesignStore({ projectRoot: projectB }).loadBoard('board-sim-flow');

      let invalidEventRejected = false;
      try {
        handleDesignBoardEvent({
          type: 'design.unknown.event' as 'design.board.flow.requested',
          projectRoot: projectA,
          board: initialBoard,
        });
      } catch {
        invalidEventRejected = true;
      }

      const corruptDir = join(projectB, '.elanous', 'design', 'boards');
      mkdirSync(corruptDir, { recursive: true });
      writeFileSync(join(corruptDir, 'corrupt.json'), '{not-valid', 'utf8');
      let corruptRejected = false;
      try {
        createDesignStore({ projectRoot: projectB }).loadBoard('corrupt');
      } catch {
        corruptRejected = true;
      }

      const observations = {
        createdOk: created.ok && existsSync(created.boardPath),
        reopenedMatches: isDeepStrictEqual(reopened, updated.board),
        stepIds: reopened?.steps.map((s) => s.id) ?? [],
        frameIds: reopened?.frames.map((f) => f.id) ?? [],
        listedCount: listedA.length,
        listedUpdatedAt: listedA[0]?.updatedAt ?? null,
        isolatedOtherProjectNull: isolatedB === null,
        invalidEventRejected,
        corruptRejected,
        failedWriteRejected: /missing data-el/.test(failedWriteReason),
        failedWriteLeftBoardUnchanged: isDeepStrictEqual(afterFailedWrite, created.board),
        injectedWriteFailed,
        injectedWriteError: injectedWriteFailed ? 'write-permission' : injectedWriteError,
        injectedFailureLeftBoardUnchanged: isDeepStrictEqual(afterInjectedFailure, created.board),
        rejectedInputs,
        boardFiles,
        strayTempFiles,
        retryDuplicateFrameIds: duplicates(reopened?.frames.map((f) => f.id) ?? []),
        retryDuplicateStepIds: duplicates(reopened?.steps.map((s) => s.id) ?? []),
        retryOrphanLinks: orphanLinks(reopened),
        retryStepFrameLinks: reopened?.steps.map(({ id, frameId }) => [id, frameId]) ?? [],
        retryFrameStepLinks: reopened?.frames.map(({ id, stepId }) => [id, stepId]) ?? [],
        retryDataEl: reopened?.frames.find((f) => f.id === 'frame-setup')?.layers[0]?.dataEl ?? null,
      };

      const expected = {
        createdOk: true,
        reopenedMatches: true,
        stepIds: ['step-welcome', 'step-setup'],
        frameIds: ['frame-welcome', 'frame-setup'],
        listedCount: 1,
        listedUpdatedAt: '2026-12-09T01:10:00.000Z',
        isolatedOtherProjectNull: true,
        invalidEventRejected: true,
        corruptRejected: true,
        failedWriteRejected: true,
        failedWriteLeftBoardUnchanged: true,
        injectedWriteFailed: true,
        injectedWriteError: 'write-permission',
        injectedFailureLeftBoardUnchanged: true,
        rejectedInputs: [
          'design store requires a non-empty projectRoot',
          'design board not found: missing-board',
        ],
        boardFiles: ['board-sim-flow.json'],
        strayTempFiles: [],
        retryDuplicateFrameIds: [],
        retryDuplicateStepIds: [],
        retryOrphanLinks: [],
        retryStepFrameLinks: [['step-welcome', 'frame-welcome'], ['step-setup', 'frame-setup']],
        retryFrameStepLinks: [['frame-welcome', 'step-welcome'], ['frame-setup', 'step-setup']],
        retryDataEl: 'design.setup.finish',
      };

      ctx.recorder.event('desktop.design-model-event', observations);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 2,
        hints: 0,
        tasks: 2,
        timeMs: 12,
      });

      return isDeepStrictEqual(observations, expected)
        ? { ok: true }
        : { ok: false, diff: JSON.stringify({ expected, actual: observations }), reason: 'design-store-event-mismatch' };
    },
  },
] satisfies readonly [SimWorldScenario];
