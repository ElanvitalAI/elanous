import { expect, test } from 'bun:test';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';
import { registerNextMissingOrgan } from './dev-task.js';

test('a recorded missing organ becomes one actionable board cell across retries', () => {
  const rows = [{
    at: '2026-12-06T12:00:00Z', agent: 'organ:dev-mission', organ: 'verb:verify',
    kpi: 'task', why: 'Verification body unavailable', source: 'verb',
  }];
  const cells = new Map<string, ChecklistAddInput>();
  const board = {
    has: (id: string) => cells.has(id),
    add: (cell: ChecklistAddInput) => { cells.set(cell.id, cell); },
  };
  expect(registerNextMissingOrgan(rows, board).status).toBe('registered');
  expect(registerNextMissingOrgan(rows, board).status).toBe('idle');
  expect([...cells.values()]).toMatchObject([{
    dispatchKind: 'code', title: 'Restore verb:verify for organ:dev-mission',
    source: expect.stringContaining('Verification body unavailable'),
  }]);
});

test('a failed board write leaves the same cell eligible for the next tick', () => {
  const rows = [{
    at: '2026-12-06T12:00:00Z', agent: 'organ:dev-mission', organ: 'convene',
    kpi: 'formation', why: 'Convener unavailable', source: 'organ',
  }];
  let attempted = '';
  const first = registerNextMissingOrgan(rows, {
    has: () => false,
    add: cell => { attempted = cell.id; throw new Error('Board unavailable'); },
  });
  expect(first).toEqual({ status: 'retry', cell: attempted, reason: 'Board unavailable' });
  expect(registerNextMissingOrgan(rows, { has: () => false, add: cell => {
    expect(cell.id).toBe(attempted);
  } })).toEqual({ status: 'registered', cell: attempted });
});
