import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { verifiedTable } from '../../../rtcu/multi-os/verified-table.js';
import { figuresIntoDesign } from '../../../rtcu/multi-os/figures-into-design.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DESIGN-FILLED-FROM-WINDOWS-REST-C2',
  title: 'Windows figures are one design history step',
  async run(ctx) {
    const at = '2026-01-01T00:00:00.000Z';
    const rows = [['Shop', 'Sales', 'Costs'], ['North', '123', '45']];
    const table = verifiedTable(Buffer.from('"Shop","Sales","Costs"\r\n"North","123","45"'), rows);
    assert.ok(table, 'Windows export must verify');
    const initial = applyCanvasOps(createDesignBoard({ id: 'board', projectId: 'p', title: 'Sales', updatedAt: at }), [{ op: 'add-frame', id: 'page', title: 'Existing', width: 500, height: 600, layers: [
      { id: 'sales', text: 'empty', at: { x: 10, y: 10, w: 180, h: 30 } },
      { id: 'costs', text: 'empty', at: { x: 10, y: 50, w: 180, h: 30 } },
      { id: 'kept', text: 'untouched', at: { x: 10, y: 90, w: 180, h: 30 } },
    ] }], at).board;
    const store = createDesignStore({ projectRoot: ctx.universeRoot, now: () => at });
    store.saveBoard(initial);
    const result = await figuresIntoDesign({ table, file: 'sales.csv', sheet: 'Sales', run: 'run-1', boardId: 'board', frameId: 'page', at }, store,
      async () => [{ row: 1, column: 1, layer: 'sales' }, { row: 1, column: 2, layer: 'costs' }]);
    assert.deepEqual(result.filled, [{ layer: 'sales', cell: 'B2', value: '123' }, { layer: 'costs', cell: 'C2', value: '45' }]);
    assert.deepEqual(result.mismatches, []);
    const saved = store.loadBoard('board')!;
    assert.deepEqual(saved.frames[0]!.layers.map(layer => layer.text), ['123', '45', 'untouched']);
    assert.deepEqual(saved.layerNotes?.map(note => JSON.parse(note.text)), [
      { file: 'sales.csv', sheet: 'Sales', cell: 'B2', run: 'run-1' },
      { file: 'sales.csv', sheet: 'Sales', cell: 'C2', run: 'run-1' },
    ]);
    const persisted = JSON.parse(readFileSync(store.boardPath('board'), 'utf8'));
    assert.equal(persisted.history.undo.length, 1, 'Windows change is exactly one persisted history step');
    assert.equal(persisted.history.redo.length, 0);
    const reopened = createDesignStore({ projectRoot: ctx.universeRoot, now: () => at });
    assert.deepEqual(reopened.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'undo', boardId: 'board' } }).board, initial);
    assert.deepEqual(reopened.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'redo', boardId: 'board' } }).board, saved);
    ctx.recorder.event('desktop.figures.history', { checked: 'one step and redo' });
    return { ok: true };
  },
}];
