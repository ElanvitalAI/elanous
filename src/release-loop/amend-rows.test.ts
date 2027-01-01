import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { amendRows, undoRows, type AmendRowsInput } from './amend-rows.js';
import { raiseWord } from './amend-word.js';
import * as store from './feature-store.js';
import { addItem, listChecklist, setItem, type ChecklistAddInput } from './checklist.js';

const V = '9.9.9', dirs: string[] = [];
afterEach(() => { resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const proof = { kind: 'sim', ref: 'supervisors/GOAL-DOOR-PROOF', status: 'new' };
const cell = (id: string, edge: string, claim = `${id} opens`, by: 'hand' | 'generator' = 'hand') => ({ id, title: id, body: `${id} did not open`, doneCriterion: `${id} is open`, origin: { by, via: 'test' },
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
test('a hand cell with a claim of two other cells is refused, a generator cell is written at the first of them', () => {
  board(); addItem(V, cell('A', 'Edge a', 'It works')); addItem(V, cell('B', 'Edge b', 'It works'));
  expect(() => addItem(V, cell('C', 'Edge c', 'It works'))).toThrow('The same claim is in 3 cells');
  expect(() => addItem(V, cell('D', 'Edge d', 'It works', 'generator'))).toThrow('the same rows stand at the open cell A');
  const items = listChecklist(V).items;
  expect(items.map(i => i.id)).toEqual(['MINE', 'A', 'B']);
  expect(items[1]!.evidence).toBeUndefined();
  expect(listChecklist(V).history.filter(h => h.id === 'A' && h.field === 'seen-again').map(h => h.to)).toEqual(['D']);
});

test('a scene that moved to another world: the word is raised, the board corrects the address, and the writer is not told that nothing was held', () => {
  const id = 'CRED-RENEW-RESULT-IS-DONE', old = `supervisors/${id}`, now = `ops/${id}`; // a scene of main that a contract named under another world
  board(); addItem(V, JSON.parse(JSON.stringify(cell(id, 'An old edge')).replaceAll('supervisors/GOAL-DOOR-PROOF', old)) as ChecklistAddInput);
  // The contract is older than the scene, so the board still holds the first address.
  const at = () => listChecklist(V).items.find(i => i.id === id)!;
  store.mutate(V, store.releasedVersion(), V, data => {
    const row = data.items.find(i => i.id === id)!; expect(row.contract!.core[0]!.proof.ref).toBe(now);
    row.contract = JSON.parse(JSON.stringify(row.contract, (key, value: unknown) => key === 'planned' ? undefined : value).replaceAll(now, old).replace('"device":"ops"', '"device":"supervisors"')) as typeof row.contract; return true;
  });
  const before = at().contract!; expect(before.core[0]!.proof.ref).toBe(old);
  const back = raiseWord({ version: V, id, expected: before, raise: 'secret', why: 'It renews a login' }, 'OP');
  expect(back).toEqual(at().contract!);
  expect(back.core[0]).toMatchObject({ claim: before.core[0]!.claim, security4: 'secret', proof: { ref: now, planned: old } });
  expect(at()).toMatchObject({ status: 'yellow', doneCriterion: `${id} is open` });
  // The door for rows and its undo hold the corrected address too.
  amendRows({ version: V, id, expected: back, edge: 'An old edge', event: 'A login ends', leaving: 'none', author: 'google', checker: 'openai', verdict: 'accept', why: '' }, 'OP');
  expect(undoRows(V, id, 'OP')).toEqual(back);
});

test('condition vocabulary does not mistake generic copied filler for a boundary', async () => {
  const { namesCondition } = await import('./amend-rows.js');
  for (const text of ['a → b', 'if it fails', 'when it expires', 'unless refused', 'after failure', 'more than five', '거부', '차단', '실패', '넘으면', '때', '하면', '3회', 'at least 2']) expect(namesCondition(text)).toBe(true);
  for (const text of ['Inputs outside the reported failures keep their current results', 'one boundary input (empty, double, expired)']) expect(namesCondition(text)).toBe(false);
});
