import assert from 'node:assert/strict';
import { applyCanvasOps } from '../../../design/canvas-ops.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { verifiedTable } from '../../../rtcu/multi-os/verified-table.js';
import { figuresIntoDesign } from '../../../rtcu/multi-os/figures-into-design.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-DESIGN-FILLED-FROM-WINDOWS', title: 'Windows figures fill an existing design',
  async run(ctx) {
    const at = '2026-01-01T00:00:00.000Z';
    const rows = [['Shop', 'Sales', 'Costs', 'Profit'], ['North', '123', '45', '78'], ['North', '456', '200', '256'], ['South', '789', '300', '489']];
    const bytes = Buffer.from(rows.map(row => row.map(x => `"${x}"`).join(',')).join('\r\n'));
    const checked = verifiedTable(bytes, rows);
    assert(checked, `Expected checked Windows table; observed ${JSON.stringify(checked)}`);
    const layers = Array.from({ length: 9 }, (_, i) => ({ id: `v${i}`, text: 'empty', at: { x: 10, y: 10 + 40 * i, w: 180, h: 30 } }));
    const initial = applyCanvasOps(createDesignBoard({ id: 'board', projectId: 'p', title: 'Sales', updatedAt: at }), [{ op: 'add-frame', id: 'page', title: 'Existing', width: 500, height: 600, layers }], at).board;
    const store = createDesignStore({ projectRoot: ctx.universeRoot, now: () => at });
    store.saveBoard(initial);
    const coordinates = [[1,1], [1,2], [1,3], [2,1], [2,2], [2,3], [3,1], [3,2]];
    const result = await figuresIntoDesign({ table: checked, file: 'sales.csv', sheet: 'Sales', run: 'run-1', boardId: 'board', frameId: 'page', at }, store,
      async () => coordinates.map(([row, column], i) => ({ row: row!, column: column!, layer: `v${i}` })));
    assert.deepEqual(result.filled.map(x => x.value), ['123','45','78','456','200','256','789','300'], `Expected eight source figures, observed ${JSON.stringify(result.filled)}`);
    assert.deepEqual(result.mismatches, [], `Expected no readback mismatches, observed ${JSON.stringify(result.mismatches)}`);
    const saved = store.loadBoard('board')!;
    assert.deepEqual(saved.frames[0]!.layers.map(x => x.text), ['123','45','78','456','200','256','789','300','empty'], `Expected eight values and untouched ninth, observed ${JSON.stringify(saved.frames[0]!.layers)}`);
    assert.deepEqual(saved.layerNotes?.map(n => JSON.parse(n.text)), result.filled.map(f => ({ file: 'sales.csv', sheet: 'Sales', cell: f.cell, run: 'run-1' })), `Expected per-cell source notes, observed ${JSON.stringify(saved.layerNotes)}`);
    const undone = store.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'undo', boardId: 'board' } }).board;
    assert.deepEqual(undone, initial, `Expected one undo to restore initial board, observed ${JSON.stringify(undone)}`);
    const longRows = [['12345678901234567890123456789012345678901234567890']];
    const long = await figuresIntoDesign({ table: longRows, file: 'sales.csv', sheet: 'Sales', run: 'run-2', boardId: 'board', frameId: 'page', at }, store, async () => [{ row: 0, column: 0, layer: 'v0' }]);
    assert.deepEqual(long.tooLong, ['v0'], `Expected too-long v0, observed ${JSON.stringify(long.tooLong)}`);
    ctx.recorder.event('desktop.figures', { seed: ctx.seed, filled: result.filled.length, tooLong: long.tooLong });
    return { ok: true };
  },
}];
