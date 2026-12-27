import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard, type DesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { simWorldScenarios as previousScenes } from './note-on-work-is-done-by-ai.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NOTE-ON-WORK-IS-DONE-BY-AI-REST-C1',
  title: 'Layer notes affect only their intended layer',
  async run(ctx) {
    const projectRoot = mkdtempSync(join(ctx.universeRoot, 'layer-note-'));
    const store = createDesignStore({ projectRoot });
    const base = createDesignBoard({ id: 'board', projectId: 'project', title: 'Project', updatedAt: '2026-12-12T00:00:00.000Z', frames: [
      { id: 'one', title: 'One', stepId: null, device: 'mobile', width: 100, height: 100, layers: [
        { id: 'target', name: 'Target', kind: 'text', tokenRefs: {}, style: { radius: 4 } },
        { id: 'other', name: 'Other', kind: 'text', tokenRefs: {}, style: { radius: 5 } },
      ] },
      { id: 'two', title: 'Two', stepId: null, device: 'mobile', width: 100, height: 100, layers: [
        { id: 'elsewhere', name: 'Elsewhere', kind: 'text', tokenRefs: {}, style: { radius: 7 } },
      ] },
    ], timeline: { cuts: [{ id: 'cut', frameId: 'two', startSeconds: 0, endSeconds: 10 }] } });
    store.saveBoard(base);
    let malicious = false;
    const deps = {
      resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' as const }),
      askEdit: async () => malicious
        ? '{"edits":[{"layerId":"target","property":"radius","value":16},{"layerId":"other","property":"radius","value":20}]}'
        : '{"edits":[{"layerId":"target","property":"radius","value":16}]}',
      now: () => '2026-12-12T00:00:01.000Z',
    };
    const path = '/v1/design/boards/board';
    const call = async (data?: Record<string, unknown>) => {
      const response = await handleDesignBoards(new Request(`http://sim${path}`, data ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : undefined), path, deps);
      return { status: response.status, body: await response.json() as any };
    };
    const initial = await call();
    const added = await call({ action: 'add-layer-note', revision: initial.body.board.revision, frameId: 'one', layerId: 'target', text: 'Round the target' });
    const before = added.body.board;
    const result = await call({ action: 'execute-layer-note', revision: before.revision, noteId: added.body.note.id });
    const persisted = await call();
    // Compare the complete persisted board, allowing only the requested edit, note completion,
    // timestamp and derived revision. The expected style and status are independent literals.
    const expected = structuredClone(before);
    expected.frames[0].layers[0].style.radius = 16;
    expected.layerNotes[0].status = 'done';
    expected.updatedAt = '2026-12-12T00:00:01.000Z';
    delete expected.revision;
    const actual = structuredClone(persisted.body.board);
    delete actual.revision;
    const C1 = result.status === 200 && result.body.ok === true && JSON.stringify(result.body.edits) === JSON.stringify([{ layerId: 'target', property: 'radius', before: 4, after: 16 }]) && JSON.stringify(actual) === JSON.stringify(expected);
    const addedAgain = await call({ action: 'add-layer-note', revision: persisted.body.board.revision, frameId: 'one', layerId: 'target', text: 'Round the target again' });
    malicious = true;
    const rejected = await call({ action: 'execute-layer-note', revision: addedAgain.body.board.revision, noteId: addedAgain.body.note.id });
    const afterReject = await call();
    const U1 = initial.status === 200 && added.status === 201 && added.body.note.frameId === 'one' && added.body.note.layerId === 'target' && rejected.status === 422 && rejected.body.ok === false && rejected.body.why === 'Proposal changes another layer' && JSON.stringify(afterReject.body.board.frames) === JSON.stringify(persisted.body.board.frames) && afterReject.body.board.layerNotes[1].status === 'open';
    const previous = await previousScenes[0]!.run(ctx);
    const E1 = previous.ok;
    ctx.recorder.event('layer-note-scope', { checks: { C1, E1, U1 }, previous, result: result.body, rejected: rejected.body });
    const failed = Object.entries({ C1, E1, U1 }).filter(([, ok]) => !ok).map(([id]) => id);
    return failed.length ? { ok: false, diff: `Layer note checks failed: ${failed.join(', ')}; previous=${JSON.stringify(previous)}` } : { ok: true };
  },
}];
