// DESIGN-MODEL-CORE-2 — Synthetic design event persists a board through the exported entry point.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  createDesignBoard,
  DESIGN_DEVICE_SPECS,
} from '../../../../apps/desktop/src/design/design-model.js';
import {
  createDesignStore,
  handleDesignBoardEvent,
} from '../../../../apps/desktop/src/design/design-store.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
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

      const updated = handleDesignBoardEvent({
        type: 'design.board.flow.requested',
        projectRoot: projectA,
        mutation: {
          kind: 'add-linked-step',
          boardId: 'board-sim-flow',
          step: { id: 'step-setup', title: 'Setup', kind: 'action', nextStepIds: [] },
          frame: {
            id: 'frame-setup',
            title: 'Setup Frame',
            device: 'desktop',
            width: DESIGN_DEVICE_SPECS.desktop.width,
            height: DESIGN_DEVICE_SPECS.desktop.height,
            layers: [
              {
                id: 'layer-finish',
                name: 'Finish Button',
                kind: 'component',
                componentId: 'comp-cta',
                tokenRefs: { fill: '--accent', text: '--text' },
              },
            ],
          },
          updatedAt: '2026-12-09T01:10:00.000Z',
        },
        requireDefinedRefs: true,
      });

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
];
