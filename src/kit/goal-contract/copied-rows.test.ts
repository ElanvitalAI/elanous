import { expect, test } from 'bun:test';
import { contractRowsState, copiedRows, draftRows, rowsGoalKey } from './copied-rows.js';

const proof = { kind: 'sim', ref: 'supervisors/X', status: 'new' };
const cell = (id: string, edge?: string, event = `Letter ${id.charCodeAt(0)} is used`) => ({ id, contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: `${id} works`, security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' }, edges: edge ? [{ id: 'E1', case: edge, expect: 'pinned', proof }] : [], ...(edge ? {} : { edges_none_reason: 'none' }), universe: [{ id: 'U1', universe: 'test', event, proof }] } });

test('a row is copied when three cells have it, whatever their names', () => {
  const board = [cell('AAA', 'AAA is placed again'), cell('BBB', 'BBB is placed again'), cell('CCC', 'The list is empty', 'Letters come in')];
  expect(contractRowsState(board[0]!, board).state).toBe('own');
  const third = contractRowsState(cell('DDD', 'DDD  is placed again'), board);
  expect(third).toMatchObject({ state: 'copied', rows: [{ field: 'edge', cells: ['AAA', 'BBB', 'DDD'] }] });
  // the cell on the board is not a second copy of the same cell
  expect(contractRowsState(cell('AAA', 'AAA is placed again'), board).state).toBe('own');
});
test('no contract and no edge are empty; the row of a maker is drafted', () => {
  expect(contractRowsState({ id: 'AAA' }, []).state).toBe('empty');
  expect(contractRowsState(cell('AAA'), []).state).toBe('empty');
  expect(contractRowsState(cell('AAA', draftRows('the relay is lost').edge), []).state).toBe('drafted');
});
test('one key for one contract', () => {
  expect(rowsGoalKey(cell('AAA', 'a'))).toBe(rowsGoalKey(cell('AAA', 'a')));
  expect(rowsGoalKey(cell('AAA', 'a'))).not.toBe(rowsGoalKey(cell('AAA', 'b')));
});
test('only the reserved device row is left out of the claims', () => {
  const c0 = (id: string, claim: string, ref: string) => { const c = cell(id, `${id} is empty`); return { id, contract: { ...c.contract, core: [{ id: 'C0', claim, security4: 'none', proof: { ...proof, ref, status: 'exists' } }, ...c.contract.core.map(r => ({ ...r, claim: `Letter ${id.charCodeAt(0)} works` }))] } }; };
  const seen = (claim: string, ref: string) => copiedRows(['AAA', 'BBB', 'CCC'].map(id => c0(id, claim, ref))).map(r => r.text).filter(t => t === claim);
  expect(seen('build sim device supervisors', 'supervisors/BUILD-SIM-DEVICE')).toEqual([]);
  expect(seen('Everything works', 'supervisors/X')).toEqual(['Everything works']);
});
