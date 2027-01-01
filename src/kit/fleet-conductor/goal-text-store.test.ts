import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { goalTextFile, openGoals, packGoals } from './goal-text-store.js';
import type { GoalRow } from './graph-nodes.js';

const row = (id: string, status: GoalRow['status'], goal: string): GoalRow => ({ id, status, goal, contract: { done: [goal] } }) as unknown as GoalRow;
const inFolder = (work: (dir: string, said: () => string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'goal-text-')), log = spyOn(console, 'error').mockImplementation(() => {});
  try { work(dir, () => log.mock.calls.flat().join('\n')); } finally { log.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
};

test('a text whose file cannot be written stays in the ledger, and moves out when it can', () => inFolder((dir, said) => {
  writeFileSync(join(dir, 'goal-text'), 'a file where the folder should be');
  const goals = { a: row('a', 'done', 'text of a'), b: row('b', 'ready' as GoalRow['status'], 'text of b') };
  const kept = JSON.parse(JSON.stringify(packGoals(dir, goals)));
  expect([kept.a.goal, kept.a.contract, kept.a.textFile, kept.b.goal]).toEqual(['text of a', { done: ['text of a'] }, undefined, 'text of b']);
  expect(said()).toContain('the text of a stays in the ledger');

  rmSync(join(dir, 'goal-text'));
  const later = JSON.parse(JSON.stringify(packGoals(dir, openGoals(dir, kept))));
  expect([later.a.goal, later.a.textFile]).toEqual([undefined, goalTextFile('a')]);
  expect(openGoals(dir, later).a.goal).toBe('text of a');
}));

test('a changed text whose file cannot be written stays too, and the old file is not named', () => inFolder(dir => {
  const opened = openGoals(dir, JSON.parse(JSON.stringify(packGoals(dir, { a: row('a', 'done', 'old') }))));
  opened.a.goal = 'new';
  rmSync(join(dir, 'goal-text'), { recursive: true }); writeFileSync(join(dir, 'goal-text'), '');
  const kept = packGoals(dir, opened);
  expect([kept.a.goal, kept.a.textFile]).toEqual(['new', undefined]);
}));

test('a file without a text is said by name and stays named', () => inFolder((dir, said) => {
  const file = join(dir, goalTextFile('a')); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, '{"id":"a"}');
  const opened = openGoals(dir, { a: { id: 'a', status: 'done', textFile: goalTextFile('a') } as unknown as GoalRow });
  expect(opened.a.goal).toBeUndefined();
  expect(said()).toContain('the file has no text');
  expect(packGoals(dir, opened).a.textFile).toBe(goalTextFile('a'));
  expect(readFileSync(file, 'utf8')).toBe('{"id":"a"}');
}));
