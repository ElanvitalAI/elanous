import { expect, test } from 'bun:test';
import { liveBusyOf } from './live.js';
import type { WorkNextContext } from '../work-pull/board-walk-live.js';
import type { BoardCell } from '../../steward/space/work-next.js';

test('work next blocks a cell when the PR list is unreadable', () => {
  const ctx = { knownSeats: () => new Set<string>(), openPrs: () => { throw new Error('offline'); } } as unknown as WorkNextContext;
  const busy = liveBusyOf('HAND-1', '0.4.25', 0, ctx, '/nonexistent');
  expect(busy?.({ id: 'CELL-A' } as BoardCell, 'HAND-1')).toBe('PR status unknown');
});
