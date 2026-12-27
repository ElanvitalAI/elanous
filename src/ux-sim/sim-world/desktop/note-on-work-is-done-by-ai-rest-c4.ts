import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { applyLayerStyleEdit } from '../../../design/layer-style-edit.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { DesignBoard } from '../../../design/design-model.js';
import type { SimWorldScenario } from '../types.js';

const body = async (response: Response): Promise<Record<string, any>> => await response.json() as Record<string, any>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NOTE-ON-WORK-IS-DONE-BY-AI-REST-C4',
  title: 'Failed AI notes remain open with their reason',
  async run(ctx) {
    const projectRoot = mkdtempSync(join(ctx.universeRoot, 'note-'));
    const store = createDesignStore({ projectRoot });
    const base = createDesignBoard({ id: 'price-film', projectId: 'p', title: 'Price film', updatedAt: '2026-12-12T00:00:00.000Z', frames: [
      { id: 'price-cut', title: 'Price table', stepId: null, device: 'mobile', width: 390, height: 844, layers: [
        { id: 'price', name: 'Price', kind: 'button', tokenRefs: {}, style: { radius: 4 } },
        { id: 'price-other', name: 'Unchanged price label', kind: 'text', tokenRefs: {}, style: { font: 'Regular 12' } },
      ] },
      { id: 'film-cut', title: 'Film at second twelve', stepId: null, device: 'mobile', width: 390, height: 844, layers: [
        { id: 'film-title', name: 'Film title', kind: 'text', tokenRefs: {}, style: { radius: 4 } },
        { id: 'hand-edit', name: 'Hand edit', kind: 'text', tokenRefs: {}, style: { radius: 7 } },
      ] },
      { id: 'removed-cut', title: 'Removed later', stepId: null, device: 'mobile', width: 390, height: 844, layers: [
        { id: 'removed-layer', name: 'Removed layer', kind: 'text', tokenRefs: {}, style: { radius: 2 } },
      ] },
    ], timeline: { cuts: [
      { id: 'price-cut-at-zero', frameId: 'price-cut', startSeconds: 0, endSeconds: 10 },
      { id: 'film-cut-at-twelve', frameId: 'film-cut', startSeconds: 10, endSeconds: 20 },
      { id: 'removed-cut-at-twenty', frameId: 'removed-cut', startSeconds: 20, endSeconds: 30 },
    ] } });
    store.saveBoard(base);
    const deps = {
      resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' as const }),
      askEdit: async (_system: string, user: string) => {
        const request = JSON.parse(user) as { frame?: { id?: string }; targetLayerId?: string };
        if (request.frame?.id === 'price-cut') return JSON.stringify({ edits: [{ layerId: 'price', property: 'radius', value: 16 }] });
        if (request.frame?.id === 'film-cut') return JSON.stringify({ edits: [{ layerId: 'film-title', property: 'radius', value: 12 }] });
        return JSON.stringify({ edits: [{ layerId: request.targetLayerId ?? 'removed-layer', property: 'radius', value: 8 }] });
      },
      now: () => '2026-12-12T00:00:01.000Z',
    };
    const call = async (action: string, board: DesignBoard, extra: Record<string, unknown> = {}) => {
      const path = '/v1/design/boards/price-film';
      const response = await handleDesignBoards(new Request(`http://sim${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, revision: (board as DesignBoard & { revision?: string }).revision, ...extra }) }), path, deps);
      return { status: response.status, body: await body(response) };
    };
    const get = async () => {
      const path = '/v1/design/boards/price-film';
      const response = await handleDesignBoards(new Request(`http://sim${path}`), path, deps);
      return (await body(response)).board as DesignBoard & { revision?: string };
    };

    let current = await get();
    const addedLayer = await call('add-layer-note', current, { frameId: 'price-cut', layerId: 'price', text: 'Make the price corners round' });
    current = addedLayer.body.board;
    const addedMoment = await call('add-moment-note', current, { momentSeconds: 12, text: 'Round the film title corners' });
    current = addedMoment.body.board;
    const handEdited = applyLayerStyleEdit(current, 'film-cut', 'hand-edit', { prop: 'radius', value: 7 }, '2026-12-12T00:00:02.000Z');
    if (!handEdited.ok) return { ok: false, diff: handEdited.reason };
    store.saveBoard(handEdited.value);
    current = await get();
    const beforeExecution = JSON.parse(JSON.stringify(current));
    const executed = await call('execute-all-notes', current);
    const after = executed.body.board as DesignBoard & { revision?: string };
    const executions = executed.body.executions as readonly { noteId: string; ok: boolean; edits: readonly { before: unknown; after: unknown }[] }[];
    const priceFrame = after.frames.find(frame => frame.id === 'price-cut')!;
    const filmFrame = after.frames.find(frame => frame.id === 'film-cut')!;
    const undo = await call('undo', after);
    const undone = undo.body.board as DesignBoard & { revision?: string };

    const failureBase = createDesignBoard({ ...base, id: 'failure-notes', title: 'Removed targets' });
    store.saveBoard(failureBase);
    let failureBoard = await (async () => {
      const path = '/v1/design/boards/failure-notes';
      return (await body(await handleDesignBoards(new Request(`http://sim${path}`), path, deps))).board as DesignBoard & { revision?: string };
    })();
    const failurePath = '/v1/design/boards/failure-notes';
    const addFailure = await handleDesignBoards(new Request(`http://sim${failurePath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'add-layer-note', revision: failureBoard.revision, frameId: 'removed-cut', layerId: 'removed-layer', text: 'Change the removed layer' }) }), failurePath, deps);
    failureBoard = (await body(addFailure)).board;
    const removed = { ...failureBoard, frames: failureBoard.frames.map(frame => frame.id === 'removed-cut' ? { ...frame, layers: [] } : frame) };
    store.saveBoard(removed);
    const removedWithRevision = await (async () => (await body(await handleDesignBoards(new Request(`http://sim${failurePath}`), failurePath, deps))).board as DesignBoard & { revision?: string })();
    const failedRun = await handleDesignBoards(new Request(`http://sim${failurePath}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'execute-all-notes', revision: removedWithRevision.revision }) }), failurePath, deps);
    const failedBody = await body(failedRun);
    const failedNote = (failedBody.board as DesignBoard).layerNotes?.[0];
    const reloaded = await body(await handleDesignBoards(new Request(`http://sim${failurePath}`), failurePath, deps));
    const persistedNote = (reloaded.board as DesignBoard).layerNotes?.[0];

    const checks = {
      C1: executed.status === 200 && executions.some(execution => execution.ok && execution.edits.some(edit => edit.before === 4 && edit.after === 16)) && priceFrame.layers.find(layer => layer.id === 'price')?.style?.radius === 16 && priceFrame.layers.find(layer => layer.id === 'price-other')?.style?.font === 'Regular 12',
      C2: executed.status === 200 && filmFrame.layers.find(layer => layer.id === 'film-title')?.style?.radius === 12 && filmFrame.layers.find(layer => layer.id === 'hand-edit')?.style?.radius === 7 && priceFrame.layers.find(layer => layer.id === 'price')?.style?.radius === 16,
      C3: executions.every(execution => execution.ok && execution.edits.every(edit => edit.before !== edit.after)) && JSON.stringify(undone) === JSON.stringify(beforeExecution),
      C4: failedRun.status === 200 && failedBody.ok === false && failedNote?.status === 'open' && failedNote?.failureReason === 'Layer not found' && persistedNote?.status === 'open' && persistedNote?.failureReason === 'Layer not found',
      E1: failedNote?.failureReason === 'Layer not found' && JSON.stringify((failedBody.board as DesignBoard).frames) === JSON.stringify(removed.frames),
      U1: addedLayer.status === 201 && addedMoment.status === 201 && executed.body.ok === true && executions.length === 2,
    };
    ctx.recorder.event('note-execution', { checks, beforeExecution, after, executions, undone, failed: failedBody });
    const failedChecks = Object.entries(checks).filter(([, value]) => !value).map(([key]) => key);
    return failedChecks.length ? { ok: false, diff: `Expected note execution checks true; failed ${failedChecks.join(', ')}; executions=${JSON.stringify(executions)}; failedNote=${JSON.stringify(failedNote)}; failedFrames=${JSON.stringify((failedBody.board as DesignBoard).frames)}` } : { ok: true };
  },
}];
