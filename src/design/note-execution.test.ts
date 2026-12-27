import { describe, expect, test } from 'bun:test';
import { createDesignBoard, type DesignBoard } from './design-model';
import { executeLayerNote, executeMomentNote } from './note-execution';

const board = (): DesignBoard => createDesignBoard({
  id: 'b', projectId: 'p', title: 'Notes', updatedAt: '2026-12-12T00:00:00.000Z',
  frames: [
    { id: 'layer-frame', title: 'Layer', stepId: null, device: 'mobile', width: 100, height: 100, layers: [
      { id: 'target', name: 'Target', kind: 'text', tokenRefs: {}, style: { radius: 4 } },
      { id: 'other', name: 'Other', kind: 'text', tokenRefs: {}, style: { radius: 5 } },
    ] },
    { id: 'cut-frame', title: 'Cut', stepId: null, device: 'mobile', width: 100, height: 100, layers: [
      { id: 'cut-target', name: 'Cut target', kind: 'text', tokenRefs: {}, style: { radius: 4 } },
      { id: 'hand', name: 'Hand edit', kind: 'text', tokenRefs: {}, style: { radius: 7 } },
    ] },
  ],
  timeline: { cuts: [{ id: 'cut-12', frameId: 'cut-frame', startSeconds: 10, endSeconds: 20 }] },
});

describe('AI note execution', () => {
  test('layer note changes only its layer and closes with an edit receipt', async () => {
    const result = await executeLayerNote({ ...board(), layerNotes: [{ id: 'n', frameId: 'layer-frame', layerId: 'target', text: 'round it', status: 'open' }] }, { id: 'n', frameId: 'layer-frame', layerId: 'target', text: 'round it', status: 'open' }, async () => '{"edits":[{"layerId":"target","property":"radius","value":16}]}', '2026-12-12T00:00:01.000Z');
    expect(result.execution).toEqual({ noteId: 'n', ok: true, edits: [{ layerId: 'target', property: 'radius', before: 4, after: 16 }] });
    if (!result.execution.ok) throw new Error('expected success');
    if (!result.board.frames[0]?.layers[0]?.style || !result.board.frames[0]?.layers[1]?.style) throw new Error('expected layer styles');
    expect(result.board.frames[0]!.layers[0]!.style.radius).toBe(16);
    expect(result.board.frames[0]!.layers[1]!.style.radius).toBe(5);
    expect(result.board.layerNotes![0]!.status).toBe('done');
  });

  test('moment note is scoped to its cut and preserves a hand edit', async () => {
    const note = { id: 'm', cutId: 'cut-12', momentSeconds: 12, text: 'round the cut target', status: 'open' as const };
    const result = await executeMomentNote({ ...board(), momentNotes: [note] }, note, async () => '{"edits":[{"layerId":"cut-target","property":"radius","value":12}]}', '2026-12-12T00:00:01.000Z');
    expect(result.execution.ok).toBe(true);
    if (!result.board.frames[1]?.layers[0]?.style || !result.board.frames[1]?.layers[1]?.style || !result.board.frames[0]?.layers[0]?.style) throw new Error('expected layer styles');
    expect(result.board.frames[1]!.layers[0]!.style.radius).toBe(12);
    expect(result.board.frames[1]!.layers[1]!.style.radius).toBe(7);
    expect(result.board.frames[0]!.layers[0]!.style.radius).toBe(4);
  });

  test('shared frames are isolated when a moment note changes one cut', async () => {
    const base = board();
    const note = { id: 'm', cutId: 'second', momentSeconds: 12, text: 'round title', status: 'open' as const };
    const shared = { ...base, timeline: { cuts: [
      { id: 'first', frameId: 'cut-frame', startSeconds: 0, endSeconds: 10 },
      { id: 'second', frameId: 'cut-frame', startSeconds: 10, endSeconds: 20 },
    ] }, momentNotes: [note] };
    const result = await executeMomentNote(shared, note, async () => '{"edits":[{"layerId":"cut-target","property":"radius","value":12}]}', '2026-12-12T00:00:01.000Z');
    expect(result.execution.ok).toBe(true);
    const cuts = result.board.timeline!.cuts;
    expect(cuts[0]!.frameId).toBe('cut-frame');
    expect(cuts[1]!.frameId).not.toBe('cut-frame');
    const first = result.board.frames.find(frame => frame.id === cuts[0]!.frameId)!;
    const second = result.board.frames.find(frame => frame.id === cuts[1]!.frameId)!;
    expect(first.layers[0]!.style!.radius).toBe(4);
    expect(second.layers[0]!.style!.radius).toBe(12);
    expect(first.layers[1]!.style!.radius).toBe(7);
    expect(second.layers[1]!.style!.radius).toBe(7);
  });

  test('removed layer leaves the note open with a reason and makes no edit', async () => {
    const original = board();
    const note = { id: 'missing', frameId: 'layer-frame', layerId: 'gone', text: 'change it', status: 'open' as const };
    const result = await executeLayerNote({ ...original, layerNotes: [note] }, note, async () => '{"edits":[]}', '2026-12-12T00:00:01.000Z');
    expect(result.execution).toEqual({ noteId: 'missing', ok: false, edits: [], why: 'Layer not found' });
    expect(result.board.layerNotes![0]).toEqual({ ...note, failureReason: 'Layer not found' });
    expect(result.board.frames).toEqual(original.frames);
  });
});
