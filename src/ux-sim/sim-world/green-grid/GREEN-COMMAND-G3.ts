import assert from 'node:assert/strict';
import { greenState, chunkCells } from '../../../kit/grid/green-state.js';
import { cell, facts, scenario } from './command-fixtures.js';

export const simWorldScenarios = scenario('GREEN-COMMAND-G3', () => {
  const part = { measured: false, proven: false, stale: false, greenWithout: false };
  const row = { id: 'C1', scene: 'fleet/example', onMain: true, prs: [], parts: [part] };
  const state = greenState(facts([
    cell('FIND'), cell('FIND'), cell('BUSY'), cell('OTHER'), cell('MONEY'),
    cell('COPY', { copied: true }), cell('LAND', { rows: [{ ...row, onMain: false, prs: [42] }] }),
    cell('NEW', { rows: [{ ...row, onMain: false }] }),
    cell('FIX', { rows: [{ ...row, parts: [{ ...part, measured: true, greenWithout: true }] }] }),
    cell('STALE', { rows: [{ ...row, parts: [{ ...part, measured: true, stale: true }] }] }),
    cell('RECEIPT', { receipt: true, rows: [{ ...row, parts: [{ ...part, measured: true, proven: true }] }] }),
    cell('WAIT', { rows: [] }),
  ]), 1);
  assert.equal(new Set(state.cells.map(c => c.cell)).size, state.cells.length, 'duplicate board names are not counted twice');
  assert.deepEqual(new Set(state.cells.map(c => c.branch)), new Set(['person', 'copied-rows', 'landing', 'new-scene', 'fix-scene', 'find-lines', 'stale-stamp', 'receipt', 'waits']));
  const result = chunkCells(state, { step: 1, chunks: 5, cells: 2, hqLoad: 100 }, { running: [['BUSY']], measuring: ['OTHER'], make: cells => ({ cells, omitted: [] }) });
  const chosen = result.chunks.flatMap(c => c.cells);
  assert.equal(new Set(chosen).size, chosen.length, 'a cell is in only one chunk');
  for (const id of ['BUSY', 'OTHER']) assert.ok(result.left.some(x => x.cell === id && x.why), `${id} is excluded with a reason`);
  assert.ok(!chosen.includes('MONEY'), 'guarded cell is excluded');
  const two = greenState(facts([cell('MIXED', { receipt: true, rows: [{ ...row, id: 'C1', parts: [{ ...part, measured: true, proven: true }] }, { ...row, id: 'E1', onMain: false }] })]), 1);
  assert.equal(two.cells[0]!.branch, 'new-scene', 'the row that is furthest from done decides');
  const long = greenState(facts(['A1', 'A2', 'A3', 'A4', 'A5'].map(id => cell(id))), 1), next = chunkCells(long, { step: 1, chunks: 1, cells: 2, hqLoad: 100 }, { running: [], measuring: [], make: cells => ({ cells: cells.filter(c => c > 'A3'), omitted: cells.filter(c => c <= 'A3').map(c => ({ cell: c, reason: 'cannot be measured' })) }) });
  // A hundred of them in front, and one that can: it comes within the rounds of an hour.
  const crowd = facts([...Array.from({ length: 100 }, (_, i) => cell(`A${String(i).padStart(3, '0')}`)), cell('Z')]); let found = -1;
  for (let minute = 0; minute < 60 && found < 0; minute++) if (chunkCells(greenState(crowd, minute * 60_000), { step: 1, chunks: 1, cells: 2, hqLoad: 100 }, { running: [], measuring: [], make: cells => ({ cells: cells.filter(c => c === 'Z'), omitted: cells.filter(c => c !== 'Z').map(c => ({ cell: c, reason: 'cannot be measured' })) }) }).chunks.length) found = minute;
  assert.ok(found >= 0, `Z was found in minute ${found}`);
  // Thirteen handfuls nobody can measure in the biggest group, more such groups after it, and one group behind them that can be measured.
  const behind = facts([...Array.from({ length: 26 }, (_, i) => cell(`B${String(i).padStart(2, '0')}`, { organ: 'biggest' })), ...['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'].flatMap(organ => Array.from({ length: 4 }, (_, i) => cell(`${organ}-${i}`, { organ }))), cell('LAST', { organ: 'z' })]); let last = -1;
  for (let minute = 0; minute < 10 && last < 0; minute++) if (chunkCells(greenState(behind, minute * 60_000), { step: 1, chunks: 1, cells: 2, hqLoad: 100 }, { running: [], measuring: [], make: cells => ({ cells: cells.filter(c => c === 'LAST'), omitted: cells.filter(c => c !== 'LAST').map(c => ({ cell: c, reason: 'cannot be measured' })) }) }).chunks.length) last = minute;
  assert.ok(last >= 0, `LAST, behind nine groups nobody can measure, was found in minute ${last}`);
  assert.deepEqual(next.chunks.map(c => c.cells), [['A4', 'A5']], 'cells that cannot be measured do not stand in front of the others');
});
