// ROSTER-SUPPLY-FOLLOW-RANK — liftRosterRank: a ranked cell's open predecessors go right before it (deepest first).
import { expect, test } from 'bun:test';
import { liftRosterRank, openPredecessors } from './roster-lift.js';

const order = (rank: ReadonlyMap<string, number> | undefined): string[] => [...(rank ?? new Map()).entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);

test('open predecessors (deepest first) take the ranked cell\'s place · green/done/other-version-done ones do not', () => {
  const cells = [
    { id: 'TOP', status: 'yellow', predecessors: ['MID', 'DONE', 'OLD'] },
    { id: 'MID', status: 'yellow', predecessors: ['ROOT'] },
    { id: 'ROOT', status: 'yellow' },
    { id: 'DONE', status: 'green' },
    { id: 'LOW', status: 'yellow' },
  ];
  const r = liftRosterRank(new Map([['TOP', 0], ['LOW', 1]]), cells, new Map([['OLD', 'done']]));
  expect(order(r.rank)).toEqual(['ROOT', 'MID', 'TOP', 'LOW']);
  expect([...r.liftedFor]).toEqual([['ROOT', 'TOP'], ['MID', 'TOP']]);
});

test('a later-ranked predecessor moves up · cycles are cut · off-board predecessors are not invented · empty rank as is', () => {
  const cells = [{ id: 'A', status: 'yellow', predecessors: ['C', 'GONE'] }, { id: 'B', status: 'yellow' }, { id: 'C', status: 'yellow', predecessors: ['A'] }];
  const r = liftRosterRank(new Map([['A', 0], ['B', 1], ['C', 2]]), cells);
  expect(order(r.rank)).toEqual(['C', 'A', 'B']);
  expect(r.liftedFor.get('C')).toBe('A');
  expect(liftRosterRank(undefined, cells).rank).toBeUndefined();
  expect(liftRosterRank(new Map(), cells).rank?.size).toBe(0);
  expect(openPredecessors(cells[0]!, new Map(cells.map(c => [c.id, c.status]))).sort()).toEqual(['C', 'GONE']);
});
