import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { verifiedTable } from '../../../rtcu/multi-os/verified-table.js';
import { figuresIntoDesign } from '../../../rtcu/multi-os/figures-into-design.js';
import type { SimWorldScenario } from '../types.js';

/** GOAL-LAND-REPAIR-64034: Windows table values fill an existing design and remain one undoable step. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64034-PROOF',
  title: 'Windows figures fill a design through the real store flow',
  async run(ctx) {
    const at = '2026-01-01T00:00:00.000Z';
    const rows = [['Shop', 'Sales', 'Costs'], ['North', '123', '45']];
    const table = verifiedTable(Buffer.from('"Shop","Sales","Costs"\r\n"North","123","45"'), rows);
    assert.ok(table, 'Windows export must verify before design filling');

    const initial = applyCanvasOps(createDesignBoard({ id: 'board', projectId: 'p', title: 'Sales', updatedAt: at }), [{
      op: 'add-frame', id: 'page', title: 'Existing', width: 500, height: 600, layers: [
        { id: 'sales', text: 'empty', at: { x: 10, y: 10, w: 180, h: 30 } },
        { id: 'costs', text: 'empty', at: { x: 10, y: 50, w: 180, h: 30 } },
        { id: 'kept', text: 'untouched', at: { x: 10, y: 90, w: 180, h: 30 } },
      ],
    }], at).board;
    const store = createDesignStore({ projectRoot: ctx.universeRoot, now: () => at });
    store.saveBoard(initial);

    const result = await figuresIntoDesign({ table, file: 'sales.csv', sheet: 'Sales', run: `proof-${ctx.seed}`, boardId: 'board', frameId: 'page', at }, store,
      async () => [{ row: 1, column: 1, layer: 'sales' }, { row: 1, column: 2, layer: 'costs' }]);
    assert.deepEqual(result.filled, [
      { layer: 'sales', cell: 'B2', value: '123' },
      { layer: 'costs', cell: 'C2', value: '45' },
    ]);
    assert.deepEqual(result.mismatches, []);

    const saved = store.loadBoard('board');
    assert(saved, 'filled design must be readable through the store');
    assert.deepEqual(saved.frames[0]!.layers.map(layer => layer.text), ['123', '45', 'untouched']);
    assert.deepEqual(saved.layerNotes?.map(note => JSON.parse(note.text)), [
      { file: 'sales.csv', sheet: 'Sales', cell: 'B2', run: `proof-${ctx.seed}` },
      { file: 'sales.csv', sheet: 'Sales', cell: 'C2', run: `proof-${ctx.seed}` },
    ]);
    const persisted = JSON.parse(readFileSync(store.boardPath('board'), 'utf8')) as { history: { undo: unknown[]; redo: unknown[] } };
    assert.equal(persisted.history.undo.length, 1, 'the fill is one persisted history step');
    assert.equal(persisted.history.redo.length, 0);

    const reopened = createDesignStore({ projectRoot: ctx.universeRoot, now: () => at });
    assert.deepEqual(reopened.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'undo', boardId: 'board' } }).board, initial);
    assert.deepEqual(reopened.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'redo', boardId: 'board' } }).board, saved);
    ctx.recorder.event('land-repair-64034', { seed: ctx.seed, filled: result.filled.length, history: 'undo-redo' });
    return { ok: true };
  },
}];
