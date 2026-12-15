import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createDesignBoard, type DesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const GRAPH = 'design-play-scene';
const yaml = `
apiVersion: elanous.dev/graph/v2
graph: { id: ${GRAPH}, version: 1.0.0, layer: flow, purpose: Preview a generated design }
loop:
  root: workflow
  stage: live
  trigger: { events: [design.requested] }
entry: generate
nodes:
  - { id: generate, type: extract, requires: gen-job.generate@1, with: { provider: design } }
edges:
  - { from: generate, on: outcome, map: { ok: done, fail: failed } }
terminal: [done, failed]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-OUTPUT-DESIGN',
  title: 'A generated design in Play opens the stored canvas frame and missing media has a reason',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'project');
    const store = createDesignStore({ projectRoot: root });
    const boardId = `mockup-${ctx.seed}`;
    const frameId = 'generated-variant';
    store.saveBoard(createDesignBoard({
      id: boardId, projectId: 'shop', title: 'Signup alternatives', updatedAt: '2026-12-14T00:00:00Z',
      frames: [
        { id: 'other-frame', title: 'Original', stepId: null, device: 'web', width: 800, height: 600, layers: [] },
        { id: frameId, title: 'Generated variant', stepId: null, device: 'web', width: 800, height: 600,
          layers: [{ id: 'generated-heading', kind: 'text', name: 'Generated heading', tokenRefs: {} }] },
      ],
    }));
    const mediaRef = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJElEQVR4nGNwrfxEU8QwasGoBaMWjFowasGoBaMWjFowNCwAABtUEEwaOlb+AAAAAElFTkSuQmCC';
    const reason = '미디어를 생성하지 못했습니다';
    const call = async (method: string, path: string, body: unknown) => handleWeavePlay(
      method, path, new Request('http://daemon.test', { method, body: JSON.stringify(body) }), { root },
    );
    const assumptions = await call('PUT', WEAVE_PLAY_ROUTES.assumptions(GRAPH), {
      apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: GRAPH, default: 'generated', sets: [
        { name: 'generated', stubs: { generate: { result: { mediaRef, boardId, frameId, projectId: 'shop' } } } },
        { name: 'missing', stubs: { generate: { ok: false, result: { boardId, frameId, reason } } } },
      ],
    });
    assert.equal(assumptions.status, 200, await assumptions.text());
    const { createElement } = requirePwa('react');
    const { renderToStaticMarkup } = requirePwa('react-dom/server');
    const { WeavePlayOutputs } = requirePwa('./src/components/editor/WeavePlayPanel.tsx');
    const render = async (set: string): Promise<string> => {
      const response = await call('POST', WEAVE_PLAY_ROUTES.play(GRAPH), { yaml, set });
      const result = await response.json() as PlayResponse;
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(result.play.outputs.length, 1);
      return renderToStaticMarkup(createElement(WeavePlayOutputs, { outputs: result.play.outputs }));
    };

    const generated = await render('generated');
    assert.ok(generated.includes(`data-el="weave.play.output.design.thumbnail" src="${mediaRef}"`), generated);
    const href = generated.match(/data-el="weave.play.output.design.open" href="([^"]+)"/)?.[1];
    assert.ok(href, generated);
    const route = new URL(href.replaceAll('&amp;', '&'), 'http://desktop.test');
    assert.equal(route.pathname, '/design/canvas');
    assert.equal(route.searchParams.get('project'), 'shop');
    const { getDesignBoard } = requirePwa('./src/lib/design/design-boards-client.ts');
    const opened: { ok: true; board: DesignBoard } | { ok: false; reason: string } = await getDesignBoard({
      fetchResponse(path: string) {
        const url = new URL(path, 'http://daemon.test');
        return handleDesignBoards(new Request(url), url.pathname, {
          projectFolder: (projectId) => projectId === 'shop' ? root : null,
        });
      },
    }, route.searchParams.get('board'), route.searchParams.get('project'));
    assert.ok(opened.ok, JSON.stringify(opened));
    const { DesignCanvasEditor } = requirePwa('./src/components/design/DesignCanvasEditor.tsx');
    const canvas = renderToStaticMarkup(createElement(DesignCanvasEditor, { board: opened.board, frameId: route.searchParams.get('frame') }));
    assert.ok(canvas.includes(`data-frame-id="${frameId}"`) && canvas.includes('Generated heading'), canvas);

    const missing = await render('missing');
    assert.ok(missing.includes('weave.play.output.design.reason') && missing.includes(reason), missing);
    assert.doesNotMatch(missing, /weave\.play\.output\.design\.(thumbnail|open)/);
    ctx.recorder.event('desktop.weave-play-output-design', { thumbnail: true, boardId, frameId, reason });
    return { ok: true };
  },
}];
