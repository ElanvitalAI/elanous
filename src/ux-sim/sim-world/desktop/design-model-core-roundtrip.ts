// DESIGN-MODEL-CORE-1 — Drive real board/step/frame model transitions across device switches and round-trip serialization.
import {
  addLinkedStepAndFrame,
  collectFrameComponentIds,
  collectFrameTokenRefs,
  createDesignBoard,
  DESIGN_DEVICE_SPECS,
  linkStepAndFrame,
  parseDesignBoardJson,
  serializeDesignBoard,
  switchDesignDevice,
  validateDesignBoard,
} from '../../../../apps/desktop/src/design/design-model.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-MODEL-CORE-ROUNDTRIP',
    title: 'Board links and frame identities survive device changes',
    async run(ctx) {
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
              kind: 'component',
              componentId: 'comp-shell',
              tokenRefs: { fill: '--surface', color: '--text' },
              children: [
                { id: 'layer-a2', name: 'CTA', kind: 'button', componentId: 'comp-cta', tokenRefs: { fill: '--accent', color: '--surface' } },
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
            { id: 'layer-b1', name: 'CTA', kind: 'component', componentId: 'comp-cta', tokenRefs: { fill: '--accent' } },
          ],
        },
      });

      const tokensBefore = board.frames.map((frame) => collectFrameTokenRefs(frame));
      const compsBefore = board.frames.map((frame) => collectFrameComponentIds(frame));

      const relinked = linkStepAndFrame(board, 'step-a', 'frame-b', '2026-12-08T12:01:00.000Z');
      const backToInitial = linkStepAndFrame(relinked, 'step-a', 'frame-a', '2026-12-08T12:02:00.000Z');
      const repaired = linkStepAndFrame(backToInitial, 'step-b', 'frame-b', '2026-12-08T12:03:00.000Z');

      const onMobile = switchDesignDevice(repaired, 'mobile', { updatedAt: '2026-12-08T12:04:00.000Z' });
      const onDesktop = switchDesignDevice(onMobile, 'desktop', { updatedAt: '2026-12-08T12:05:00.000Z' });
      const encoded = serializeDesignBoard(onDesktop);
      const parsed = parseDesignBoardJson(encoded, { requireDefinedRefs: true });

      const brokenCheck = validateDesignBoard({
        ...onDesktop,
        frames: onDesktop.frames.map((f, idx) => (idx === 0 ? { ...f, stepId: 'step-missing' } : f)),
      });

      ctx.recorder.event('design-model:roundtrip', {
        parsedOk: parsed.ok,
        activeDevice: parsed.ok ? parsed.board.activeDevice : null,
        stepLinks: parsed.ok ? parsed.board.steps.map((s) => `${s.id}->${s.frameId}`) : [],
        frameLinks: parsed.ok ? parsed.board.frames.map((f) => `${f.id}->${f.stepId}`) : [],
        brokenRejected: !brokenCheck.ok,
      });

      if (!parsed.ok) return { ok: false, diff: `roundtrip parse failed: ${parsed.errors.join('; ')}`, reason: 'roundtrip parse failed' };
      if (brokenCheck.ok) return { ok: false, diff: 'broken link unexpectedly validated ok', reason: 'broken link accepted' };

      const tokensAfter = parsed.board.frames.map((frame) => collectFrameTokenRefs(frame));
      const compsAfter = parsed.board.frames.map((frame) => collectFrameComponentIds(frame));
      const linksMatch = JSON.stringify(parsed.board.steps.map((s) => [s.id, s.frameId])) === JSON.stringify([['step-a', 'frame-a'], ['step-b', 'frame-b']])
        && JSON.stringify(parsed.board.frames.map((f) => [f.id, f.stepId])) === JSON.stringify([['frame-a', 'step-a'], ['frame-b', 'step-b']]);

      if (!linksMatch || JSON.stringify(tokensAfter) !== JSON.stringify(tokensBefore) || JSON.stringify(compsAfter) !== JSON.stringify(compsBefore)) {
        return {
          ok: false,
          diff: `roundtrip lost invariants: links=${linksMatch} tokens=${JSON.stringify({ tokensBefore, tokensAfter })} comps=${JSON.stringify({ compsBefore, compsAfter })}`,
          reason: 'design invariants diverged across device switch',
        };
      }

      ctx.recorder.event('simkit.metric', {
        steps_preserved: parsed.board.steps.length,
        frames_preserved: parsed.board.frames.length,
        token_refs_preserved: tokensAfter.flat().length,
        component_ids_preserved: compsAfter.flat().length,
      });
      return { ok: true };
    },
  },
];
