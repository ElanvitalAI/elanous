import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { amendRows, type AmendRowsInput } from './amend-rows.js';
import { addItem, listChecklist, setItem, type ChecklistAddInput } from './checklist.js';

const V = '9.9.9', dirs: string[] = [];
afterEach(() => { resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const proof = { kind: 'sim', ref: 'supervisors/GOAL-DOOR-PROOF', status: 'new' };
const cell = (id: string, edge: string, claim = `${id} opens`, by: 'hand' | 'generator' = 'hand') => ({ id, title: id, doneCriterion: `${id} is open`, origin: { by, via: 'test' },
  contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4: 'none', proof }], sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `A key for ${id.toLowerCase()} comes`, proof }] } }) as unknown as ChecklistAddInput;
const board = () => { const d = mkdtempSync(join(tmpdir(), 'amend-rows-')); dirs.push(d); setElanousConfigDir(d); addItem(V, cell('MINE', 'An old edge')); return listChecklist(V).items[0]!; };
/** `meanwhile` runs after the board was read and before the write. */
const ask = (meanwhile: () => void): AmendRowsInput => {
  const expected = board().contract!;
  return { version: V, id: 'MINE', get expected() { meanwhile(); return expected; }, edge: 'The door is locked', event: 'A key turns', leaving: 'none', author: 'google', checker: 'openai', verdict: 'accept', why: '' };
};
const mine = () => listChecklist(V).items.find(i => i.id === 'MINE')!;

test('two cells that take the same row between the check and the write stop the write', () => {
  const input = ask(() => { addItem(V, cell('A', 'The door is locked')); addItem(V, cell('B', 'The door is locked')); });
  expect(() => amendRows(input, 'OP')).toThrow('is in 3 cells');
  expect(mine().contract!.edges[0]!.case).toBe('An old edge');
});
test('a done criterion that somebody changed in between is not written back', () => {
  const input = ask(() => { setItem(V, 'MINE', { doneCriterion: 'It is open and it closes' }, 'OP'); });
  expect(() => amendRows(input, 'OP')).toThrow();
  expect(mine()).toMatchObject({ doneCriterion: 'It is open and it closes', contract: { edges: [{ case: 'An old edge' }] } });
});
test('a hand cell with a claim of two other cells is refused, a generator cell is not', () => {
  board(); addItem(V, cell('A', 'Edge a', 'It works')); addItem(V, cell('B', 'Edge b', 'It works'));
  expect(() => addItem(V, cell('C', 'Edge c', 'It works'))).toThrow('The same claim is in 3 cells');
  addItem(V, cell('D', 'Edge d', 'It works', 'generator'));
  expect(listChecklist(V).items.map(i => i.id)).toEqual(['MINE', 'A', 'B', 'D']);
});

test('condition vocabulary does not mistake generic copied filler for a boundary', async () => {
  const { namesCondition } = await import('./amend-rows.js');
  for (const text of ['a → b', 'if it fails', 'when it expires', 'unless refused', 'after failure', 'more than five', '거부', '차단', '실패', '넘으면', '때', '하면', '3회', 'at least 2']) expect(namesCondition(text)).toBe(true);
  for (const text of ['Inputs outside the reported failures keep their current results', 'one boundary input (empty, double, expired)']) expect(namesCondition(text)).toBe(false);
});
