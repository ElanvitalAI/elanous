import { expect, test } from 'bun:test';
import { refusalOf } from './light-repair.js';
import type { ConductorDeps, GoalRow } from './graph-nodes.js';

const deps = (why: string | null = null) => ({ ports: { repairWhy: () => why } }) as unknown as Pick<ConductorDeps, 'ports'>;
const goal = (title: string, text = '') => ({ title, goal: text }) as GoalRow;

test('a repair can name its refusal without an available board', () => {
  expect(refusalOf(deps(), goal('proof only: CELL asks for a repair'))).toBe('proof only: CELL asks for a repair');
  expect(refusalOf(deps(), goal('Repair the red check of PR #123'))).toBe('Repair the red check of PR #123');
  expect(refusalOf(deps(), goal('salvaged-draft #123 of CELL — title'))).toBe('salvaged-draft #123 of CELL — title');
  expect(refusalOf(deps(), goal('unrelated title'))).toBeNull();
});

test('the task and board precede the title; blank board answers do not hide the task', () => {
  const g = goal('Repair the red check of PR #123', 'Task: PR #123 @ abcdef — proof only: CELL asks for a repair');
  expect(refusalOf(deps(''), g)).toBe('proof only: CELL asks for a repair');
  expect(refusalOf(deps('board refusal'), g)).toBe('board refusal');
});
