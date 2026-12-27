import assert from 'node:assert/strict';
import { greenState, chunkCells } from '../../../kit/grid/green-state.js';
import { cell, facts, scenario } from './command-fixtures.js';

export const simWorldScenarios = scenario('GREEN-COMMAND-G9', () => {
  assert.equal(greenState(facts([]), 1).yellow, 0, 'empty board');
  const part = { measured: false, proven: false, stale: false, greenWithout: false };
  const row = { id: 'C1', scene: 'fleet/example', onMain: true, prs: [], parts: [] };
  const board = Array.from({ length: 6300 }, (_, n) => cell(`CELL-${n}`));
  board[0] = cell('NO-PART', { rows: [row] });
  board[1] = cell('MANY-PARTS', { rows: [{ ...row, parts: Array.from({ length: 200 }, () => part) }] });
  const state = greenState(facts(board), 1);
  assert.equal(state.yellow, 6300, 'every yellow cell counted');
  assert.equal(state.cells.length, 6300, 'every yellow cell classified');
  assert.equal(state.cells.find(c => c.cell === 'NO-PART')?.branch, 'waits', 'no promise is a wait');
  assert.equal(state.cells.find(c => c.cell === 'MANY-PARTS')?.parts, 200, 'all parts counted');
  const result = chunkCells(state, { step: 1, chunks: 2, cells: 3, hqLoad: 100 }, { running: [], measuring: [], make: cells => ({ cells, omitted: [] }) });
  assert.ok(result.chunks.length <= 2 && result.chunks.every(c => c.cells.length <= 3), 'capacity holds for a large board');
  assert.equal(result.left.length + result.chunks.flatMap(c => c.cells).length, 6300, 'no cell disappears');
});
