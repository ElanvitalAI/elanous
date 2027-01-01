// C1 proof at the shipped Windows-table -> design-fill entry point. The prior scene is run unchanged first.
import assert from 'node:assert/strict';
import { createDesignBoard } from '../../../design/design-model.js';
import { applyCanvasOps, describeBoard } from '../../../design/canvas-ops.js';
import { createDesignStore } from '../../../design/design-store.js';
import { figuresIntoDesign } from '../../../rtcu/multi-os/figures-into-design.js';
import { verifiedTable } from '../../../rtcu/multi-os/verified-table.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as delivered } from './WINMAC-DESIGN-FILLED-FROM-WINDOWS.js';

const at = '2026-12-28T00:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-WINMAC-DESIGN-FILLED-FROM-WINDOWS-REST-C1',
  title: 'Windows table values and cell provenance survive design page read-back',
  async run(ctx) {
    // E1: retain the delivered case and its inputs/checks verbatim.
    const deliveredResult = await delivered[0]!.run(ctx);
    if (!deliveredResult.ok) return deliveredResult;

    const rows = [
      ['Product', 'Units', 'Revenue'],
      ['North', '123', '4500'],
      ['South', '456', '7800'],
    ];
    const bytes = Buffer.from(rows.map(row => row.map(value => `"${value}"`).join(',')).join('\r\n'));
    const table = verifiedTable(bytes, rows);
    if (!table) return simWorldFailure('expected a verified Windows table, observed no table', 'Windows table was not verified');

    const boardId = `promise-board-${ctx.seed}`;
    const store = createDesignStore({ projectRoot: ctx.universeRoot, now: () => at });
    const initial = createDesignBoard({ id: boardId, projectId: 'sim', title: 'Sales page', updatedAt: at });
    const layers = ['units', 'revenue'].map((id, i) => ({ id, name: id, text: 'empty', at: { x: 10, y: 10 + 40 * i, w: 180, h: 30 } }));
    const withPage = applyCanvasOps(initial, [{
      op: 'add-frame', id: 'sales-page', title: 'Sales', width: 500, height: 300, layers,
    }], at).board;
    store.saveBoard(withPage);

    // U1: only cell addresses come from the synthetic mapper; figuresIntoDesign reads values from the verified table.
    const result = await figuresIntoDesign({ table, file: 'sales.xlsx', sheet: 'Sales', run: `seed-${ctx.seed}`, boardId, frameId: 'sales-page', at }, store,
      async () => [{ row: 1, column: 1, layer: 'units' }, { row: 1, column: 2, layer: 'revenue' }]);
    const expectedFilled = [
      { layer: 'units', cell: 'B2', value: '123' },
      { layer: 'revenue', cell: 'C2', value: '4500' },
    ];
    if (JSON.stringify(result.filled) !== JSON.stringify(expectedFilled)) {
      return simWorldFailure(`expected filled ${JSON.stringify(expectedFilled)}, observed ${JSON.stringify(result.filled)}`, 'filled values differed');
    }
    if (result.mismatches.length) return simWorldFailure(`expected no read-back mismatches, observed ${JSON.stringify(result.mismatches)}`, 'cell-to-layer read-back mismatch');

    const read = store.loadBoard(boardId);
    assert(read, 'saved design could not be read back');
    const page = describeBoard(read);
    for (const filled of expectedFilled) {
      const expectedValue = `«${filled.value}»`;
      const expectedSource = JSON.stringify({ file: 'sales.xlsx', sheet: 'Sales', cell: filled.cell, run: `seed-${ctx.seed}` });
      if (!page.includes(expectedValue) || !page.includes(expectedSource)) {
        return simWorldFailure(`expected ${expectedValue} and source ${expectedSource}, observed page ${page}`, 'page read-back did not show value and source cell');
      }
    }
    ctx.recorder.event('desktop.promise-kept', { seed: ctx.seed, checked: 'filled value equality and file/sheet/cell provenance on page read-back' });
    return { ok: true };
  },
}];
