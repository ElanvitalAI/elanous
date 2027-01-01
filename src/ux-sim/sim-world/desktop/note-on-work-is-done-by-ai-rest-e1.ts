import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldScenarios as prior } from './note-on-work-is-done-by-ai.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(join(process.cwd(), 'apps/pwa/package.json'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NOTE-ON-WORK-IS-DONE-BY-AI-REST-E1',
  title: 'Removed note targets are reported without changing the board',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'note-removal-'));
    const store = createDesignStore({ projectRoot: root });
    const board = createDesignBoard({ id: 'board', projectId: 'p', title: 'Notes', updatedAt: '2026-12-12T00:00:00.000Z', frames: [
      { id: 'frame', title: 'Frame', stepId: null, device: 'mobile', width: 100, height: 100, layers: [{ id: 'present', name: 'Present', kind: 'text', tokenRefs: {}, style: {} }] },
    ], timeline: { cuts: [{ id: 'present-cut', frameId: 'frame', startSeconds: 0, endSeconds: 10 }] },
    layerNotes: [
      { id: 'l1', frameId: 'frame', layerId: 'gone', text: 'Missing layer note', status: 'open' },
      { id: 'l2', frameId: 'frame', layerId: 'present', text: 'Existing layer note', status: 'open' },
    ], momentNotes: [
      { id: 'm1', cutId: 'gone-cut', momentSeconds: 12, text: 'Missing cut note', status: 'open' },
      { id: 'm2', cutId: 'present-cut', momentSeconds: 0, text: 'Existing cut note', status: 'open' },
    ] });
    store.saveBoard(board);
    const before = JSON.stringify(store.loadBoard('board'));
    const path = '/v1/design/boards/board';
    const response = await handleDesignBoards(new Request(`http://sim${path}`), path, { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }) });
    assert.equal(response.status, 200);
    const payload = await response.json() as { board: typeof board };
    const { createElement } = pwa('react');
    const { renderToStaticMarkup } = pwa('react-dom/server');
    const { DesignCanvasEditor } = pwa('./src/components/design/DesignCanvasEditor.tsx');
    let saves = 0;
    const render = () => renderToStaticMarkup(createElement(DesignCanvasEditor, { board: payload.board, frameId: 'frame', applyClient: {}, onSave: () => { saves++; } })) as string;
    const html = render();
    assert.match(html, /Missing layer note[\s\S]*?Layer was removed\./);
    assert.match(html, /Missing cut note[\s\S]*?Cut was removed\./);
    assert.equal((html.match(/Layer was removed\./g) ?? []).length, 1);
    assert.equal((html.match(/Cut was removed\./g) ?? []).length, 1);
    assert.equal(render(), html);
    assert.equal(saves, 0);
    assert.equal(JSON.stringify(store.loadBoard('board')), before);
    const empty = createDesignBoard({ id: 'empty', projectId: 'p', title: 'Empty', updatedAt: '2026-12-12T00:00:00.000Z', frames: [],
      layerNotes: [{ id: 'l', frameId: 'gone-frame', layerId: 'gone-layer', text: 'Orphan layer request', status: 'open' }],
      momentNotes: [{ id: 'm', cutId: 'gone-cut', momentSeconds: 0, text: 'Orphan cut request', status: 'open' }] });
    store.saveBoard(empty);
    const emptyBefore = JSON.stringify(store.loadBoard('empty'));
    const writes: string[] = [];
    const client = { fetchResponse: async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET' && !(init.method === 'POST' && JSON.parse(String(init.body)).action === 'design-order-list')) writes.push(init.method);
      const parsed = new URL(url, 'http://sim');
      return handleDesignBoards(new Request(parsed, init), parsed.pathname, { resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }) });
    } };
    const { driveRemovedNotes } = pwa('./src/components/design/sim-removed-notes-driver.tsx');
    const notice = await driveRemovedNotes(client, 'empty');
    assert.match(notice, /Orphan layer request\s*Layer was removed\./);
    assert.match(notice, /Orphan cut request\s*Cut was removed\./);
    assert.equal(await driveRemovedNotes(client, 'empty'), notice);
    assert.deepEqual(writes, []);
    assert.equal(JSON.stringify(store.loadBoard('empty')), emptyBefore);
    const previous = await prior[0]!.run(ctx);
    assert.equal(previous.ok, true, JSON.stringify(previous));
    ctx.recorder.event('removed-notes', { layer: 'Layer was removed.', cut: 'Cut was removed.', saves });
    return { ok: true };
  },
}];
