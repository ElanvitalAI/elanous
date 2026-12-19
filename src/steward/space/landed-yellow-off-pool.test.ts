import { expect, test } from 'bun:test';
import { liveCellLanes } from './sources.js';
import { parseMergeLog } from '../../release-loop/green-triage.js';
import { workNext } from './work-next.js';

test('real work-next skips landed yellow without hiding unmerged work', () => {
  const now = Date.parse('2026-12-01T03:00:00Z');
  const cells = [
    { id: 'LANDED', title: 'landed', status: 'yellow', updatedAt: '2026-11-01T00:00:00Z', evidence: 'PR #40000 merged' },
    { id: 'FRESH', title: 'fresh', status: 'yellow', updatedAt: '2026-11-02T00:00:00Z', evidence: '' },
  ];
  const lanes = liveCellLanes('0.4.20', cells, { triage: { merged: parseMergeLog(`${'a'.repeat(40)}\tfix: landed (#40000)`), greenLanes: [] } });
  expect(lanes.cells.LANDED).toBe('evidence');
  const claimed: string[] = [];
  const result = workNext('HAND-1', {
    now: () => now, version: '0.4.20', cells: () => cells, lanes: () => lanes,
    scopeOf: () => 'TC', lastActiveMs: () => undefined, isCoordinator: () => false, isJudge: () => false,
    swap: (id) => { claimed.push(id); return { outcome: 'swapped' as const }; },
  });
  expect(result.code).toBe(0);
  expect(claimed).toEqual(['FRESH']);
});

test.each(['judge', 'evidence'] as const)('judge pull retains access to %s lane', (lane) => {
  const cells = [{ id: 'JUD-CELL', title: 'judge work', status: 'yellow', owner: 'JUD', updatedAt: '2026-11-01T00:00:00Z' }];
  const claimed: string[] = [];
  const result = workNext('JUD-HAND', {
    now: () => Date.parse('2026-12-01T03:00:00Z'), version: '0.4.20', cells: () => cells,
    lanes: () => ({ cells: { 'JUD-CELL': lane } }),
    scopeOf: () => 'JUD', lastActiveMs: () => undefined, isCoordinator: (s) => s === 'JUD', isJudge: (s) => s.startsWith('JUD'),
    swap: (id) => { claimed.push(id); return { outcome: 'swapped' as const }; },
  });
  expect(result.code).toBe(0);
  expect(claimed).toEqual(['JUD-CELL']);
});
