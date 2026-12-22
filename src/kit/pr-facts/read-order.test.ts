import { expect, test } from 'bun:test';
import type { CellIn } from '../../judge-butler/done-when.js';
import { factsReadOrder, locallyMissing } from './read-order.js';

const cell = (id: string, evidence: string, updatedAt = '2026-12-01T00:00:00Z', status = 'yellow') => ({ id, title: id, status, evidence, updatedAt }) as unknown as CellIn;
const head = 'a'.repeat(40);

test('a ready old PR is read before newer PRs of cells that lack more, and a cell keeps its PRs together', () => {
  const cells = [cell('NEW', '#900 #901'), cell('READY', '#100 #800'), cell('GREEN', '#950', undefined, 'green')];
  const missing = (c: CellIn) => (c.id === 'READY' ? 0 : 2);
  expect(factsReadOrder(cells, new Set([100, 800, 900, 901, 950]), missing)).toEqual([100, 800, 900, 901, 950]);
});

test('equal cells: the longest wait first · every asked PR once · PRs not asked stay out', () => {
  const cells = [cell('B', '#103 #102', '2026-12-02T00:00:00Z'), cell('A', '#101 #102', '2026-12-01T00:00:00Z')];
  expect(factsReadOrder(cells, new Set([101, 102, 107, 109]), () => 0)).toEqual([101, 102, 109, 107]);
});

test('missing counts the receipt and the review; a failed review, an unknown head or an unreadable receipt counts as missing', () => {
  const at = (receipt: unknown, verdict: string | null, landed: string | null = head) => locallyMissing('/none', {
    landedHead: () => landed, mergedHead: () => null, receipt: () => { if (receipt === 'broken') throw new Error('unreadable'); return receipt as never; },
  }, () => (verdict ? { verdict, must: [], securityFindings: [], findings: [] } as never : null))(cell('C', '#1'), [1]);
  expect(at({ focusedExit: 0 }, 'pass')).toBe(0);
  expect(at({ focusedExit: 0 }, 'fail')).toBe(1);
  expect(at({ focusedExit: 1 }, null)).toBe(2);
  expect(at({ focusedExit: 0 }, 'pass', null)).toBe(2);
  expect(at('broken', 'pass')).toBe(2);
});

test('one finished PR does not make a cell ready: its worst PR counts', () => {
  const missing = locallyMissing('/none', { landedHead: () => head, mergedHead: () => null, receipt: pr => (pr === 1 ? { focusedExit: 0 } : null) as never },
    (_root, pr) => (pr === 1 ? { verdict: 'pass', must: [], securityFindings: [], findings: [] } as never : null));
  expect(missing(cell('C', '#1'), [1])).toBe(0);
  expect(missing(cell('C', '#1 #2'), [1, 2])).toBe(2);
});
