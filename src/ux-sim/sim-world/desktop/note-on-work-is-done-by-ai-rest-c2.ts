import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createDesignBoard, type DesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NOTE-ON-WORK-IS-DONE-BY-AI-REST-C2',
  title: 'A moment note changes only its cut and preserves manual edits',
  async run(ctx) {
    const projectRoot = mkdtempSync(join(ctx.universeRoot, 'moment-'));
    const store = createDesignStore({ projectRoot });
    store.saveBoard(createDesignBoard({ id: 'film', projectId: 'p', title: 'Film', updatedAt: '2026-12-12T00:00:00.000Z', frames: [
      { id: 'shared', title: 'Shared', stepId: null, device: 'mobile', width: 100, height: 100, layers: [
        { id: 'title', name: 'Title', kind: 'text', tokenRefs: {}, style: { radius: 4 } },
        { id: 'hand', name: 'Manual edit', kind: 'text', tokenRefs: {}, style: { radius: 7, font: 'Manual' } },
      ] },
    ], timeline: { cuts: [
      { id: 'first', frameId: 'shared', startSeconds: 0, endSeconds: 10 },
      { id: 'second', frameId: 'shared', startSeconds: 10, endSeconds: 20 },
    ] } }));
    const deps = { resolveRepository: () => ({ repoRoot: projectRoot, repoSource: 'config' as const }), now: () => '2026-12-12T00:00:01.000Z', askEdit: async (_system: string, user: string) => {
      const request = JSON.parse(user) as { request: string };
      return JSON.stringify({ edits: [{ layerId: 'title', property: 'radius', value: request.request === 'Round the title' ? 12 : 18 }] });
    } };
    const path = '/v1/design/boards/film';
    const get = async () => (await (await handleDesignBoards(new Request(`http://sim${path}`), path, deps)).json() as any).board;
    const post = async (action: string, board: DesignBoard & { revision: string }, extra: Record<string, unknown>) => {
      const response = await handleDesignBoards(new Request(`http://sim${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, revision: board.revision, ...extra }) }), path, deps);
      return { status: response.status, body: await response.json() as any };
    };
    const initial = await get();
    const added = await post('add-moment-note', initial, { momentSeconds: 12, text: 'Round the title' });
    const executed = await post('execute-moment-note', added.body.board, { noteId: added.body.note.id });
    const after = await get();
    const cuts = after.timeline.cuts;
    const first = after.frames.find((f: { id: string }) => f.id === cuts[0].frameId);
    const second = after.frames.find((f: { id: string }) => f.id === cuts[1].frameId);
    // Save a hand edit made after the first execution via the normal board door.
    const manual = { ...after, frames: after.frames.map((frame: any) => frame.id === cuts[1].frameId ? { ...frame, layers: frame.layers.map((layer: any) => layer.id === 'hand' ? { ...layer, style: { ...layer.style, radius: 9 } } : layer) } : frame) };
    const savedManual = await handleDesignBoards(new Request(`http://sim${path}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(manual) }), path, deps);
    const manualBoard = (await savedManual.json() as any).board;
    const changed = await post('change-moment-note', manualBoard, { noteId: added.body.note.id, text: 'Round the title more' });
    if (changed.status !== 200 || !changed.body.board) return { ok: false, diff: `CHANGE: note change refused (${changed.status})` };
    const invalid = await post('change-moment-note', changed.body.board, { noteId: added.body.note.id, text: ' ' });
    const stale = await post('change-moment-note', manualBoard, { noteId: added.body.note.id, text: 'Stale change' });
    const missing = await post('change-moment-note', changed.body.board, { noteId: 'missing', text: 'Missing' });
    const rerun = await post('execute-moment-note', changed.body.board, { noteId: added.body.note.id });
    const final = await get();
    const finalFirst = final.frames.find((f: { id: string }) => f.id === final.timeline.cuts[0].frameId);
    const finalSecond = final.frames.find((f: { id: string }) => f.id === final.timeline.cuts[1].frameId);
    const checks = {
      CHANGE: savedManual.status === 200 && changed.status === 200 && changed.body.note.id === added.body.note.id && changed.body.note.text === 'Round the title more' && changed.body.note.status === 'open' && rerun.status === 200 && rerun.body.ok === true && rerun.body.edits[0].before === 12 && rerun.body.edits[0].after === 18 && finalFirst?.layers[0]?.style?.radius === 4 && finalFirst?.layers[1]?.style?.radius === 7 && finalSecond?.layers[0]?.style?.radius === 18 && finalSecond?.layers[1]?.style?.radius === 9 && finalSecond?.layers[1]?.style?.font === 'Manual' && final.momentNotes[0].status === 'done',
      REFUSALS: invalid.status === 400 && invalid.body.why === 'Invalid note' && stale.status === 409 && stale.body.why === 'The board changed' && missing.status === 422 && missing.body.why === 'Note not found',
      C1: added.status === 201 && executed.status === 200 && executed.body.ok === true && added.body.note.cutId === 'second' && first?.layers[0]?.style?.radius === 4 && second?.layers[0]?.style?.radius === 12 && first?.layers[1]?.style?.radius === 7 && second?.layers[1]?.style?.radius === 7 && second?.layers[1]?.style?.font === 'Manual',
      E1: first?.id === 'shared' && first?.layers[0]?.style?.radius === 4 && after.momentNotes[0].status === 'done',
      U1: added.status === 201 && executed.status === 200 && executed.body.ok === true && executed.body.edits?.[0]?.before === 4 && executed.body.edits?.[0]?.after === 12,
    };
    ctx.recorder.event('moment-cut', { checks, after });
    const failures = Object.entries(checks).filter(([, ok]) => !ok).map(([id]) => id);
    return failures.length ? { ok: false, diff: `Failed checks: ${failures.join(', ')}` } : { ok: true };
  },
}];
