import assert from 'node:assert/strict';
import { greenState, chunkCells } from '../../../kit/grid/green-state.js';
import { cell, facts, scenario } from './command-fixtures.js';

export const simWorldScenarios = scenario('GREEN-COMMAND-G13', () => {
  const names = ['MONEY-1', 'SECRET-2', 'DELETE-3', 'CUSTOMER-4', 'TOKEN-5', 'WATCH-DEVICE-6'];
  const input = [...names.map(id => cell(id)), cell('DEVICE', { hold: 'real-devices' }), cell('HOLD-MONEY', { hold: 'money' }), cell('HOLD-CUSTOMERS', { hold: 'customers' }), cell('SECURITY', { rows: [{ id: 'C1', scene: 'fleet/example', onMain: true, prs: [], security4: 'security-review', parts: [{ measured: false, proven: false, stale: false, greenWithout: false }] }] }), cell('SAFE')];
  const state = greenState(facts(input), 1);
  assert.equal(state.cells.length, input.length, 'every yellow cell has a branch');
  assert.ok(state.cells.every(c => c.why), 'every branch explains why');
  for (const id of [...names, 'DEVICE', 'HOLD-MONEY', 'HOLD-CUSTOMERS', 'SECURITY']) assert.equal(state.cells.find(c => c.cell === id)?.branch, 'person', `${id} needs a person`);
  const result = chunkCells(state, { step: 1, chunks: 10, cells: 10, hqLoad: 100 }, { running: [], measuring: [], make: cells => ({ cells, omitted: [] }) });
  assert.deepEqual(result.chunks.flatMap(c => c.cells), ['SAFE'], 'guarded cells never enter a chunk');
});
