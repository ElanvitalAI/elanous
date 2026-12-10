import { expect, test } from 'bun:test';
import { workBlock, type CellBlockRow } from '../../../steward/space/cell-block.js';

test('BLOCK-UNREGISTERED-REROUTE routes RES to OP and records the original target', () => {
  const rows: CellBlockRow[] = [];
  const result = workBlock('HAND', 'CELL', { on: 'RES', reason: 'decision' }, {
    targetPane: 'unknown', isKnownSeat: (seat: string) => ['HAND', 'OP'].includes(seat),
    now: () => 0, version: 'test', cells: () => [{ id: 'CELL', status: 'yellow', owner: 'HAND' }],
    scopeOf: () => '', blocks: () => rows, swap: () => ({ outcome: 'swapped' }),
    mail: () => undefined, record: row => { rows.push(row); },
  });
  expect(rows[0]?.on).toBe('OP');
  expect(rows[0]?.reroutedFrom).toBe('RES');
  expect(result.line).toContain('RES 은 조직표에 없음 → OP');
});
