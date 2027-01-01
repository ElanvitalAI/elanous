import { expect, test } from 'bun:test';
import { calcSource, oneBox } from './index';
import { calculate } from './calc';

test('local arithmetic is the first copy action and refuses ambiguous inputs', () => {
  const cases: [string, string][] = [
    ['1290000*0.033', '42570'], ['2+3*4', '14'], ['(2+3)*4', '20'],
    ['20/4', '5'], ['3 - 5', '-2'], ['0*2', '0'], ['0.1+0.2', '0.3'],
    ['12÷3', '4'], ['12×3', '36'], ['-2+3', '1'],
    ['1억 2만', '100020000'], ['1억2만+3', '100020003'],
  ];
  for (const [query, answer] of cases) {
    const row = oneBox(query, [calcSource], 8)[0];
    expect(row?.title).toBe(answer);
    expect(row?.action).toEqual({ type: 'copy', text: answer });
  }
  for (const input of ['010-' + '1234-5678', '2026-12-30', '0.4.33', '1/0', '0/0', '', ' ', '12', '1.2.3', '1+', '1*', '1..2+3', '(1+2', '1+2)', 'https://x', 'USD 10', '10원', 'a+1', '2026-12-31', '2**3']) {
    expect(oneBox(input, [calcSource], 8).some(row => row.action.type === 'copy')).toBe(false);
  }
});

test('explicit calculator wins over the fallback and refused dates remain drafts', () => {
  expect(oneBox('2+3', [calcSource], 1)).toEqual([{ id: 'calculation', kind: 'command', title: '5', detail: '', action: { type: 'copy', text: '5' } }]);
  expect(oneBox('2026-12-30', [calcSource], 8).map(row => row.action.type)).toEqual(['ask']);
  expect(oneBox('2+3', [], 8)[0]?.action).toEqual({ type: 'calculation' });
});

test('city conversion uses platform DST and shows the date difference', () => {
  expect(calculate('시드니 9시', new Date('2026-01-15T00:00:00Z'), 'Asia/Seoul')).toBe('07:00');
  expect(calculate('시드니 9시', new Date('2026-07-15T00:00:00Z'), 'Asia/Seoul')).toBe('08:00');
  expect(calculate('뉴욕 23시', new Date('2026-01-15T12:00:00Z'), 'Asia/Seoul')).toBe('13:00 (+1 day)');
  expect(calculate('서울 1시', new Date('2026-01-15T12:00:00Z'), 'America/New_York')).toBe('11:00 (-1 day)');
  expect(calculate('1/0^1', new Date(), 'Asia/Seoul')).toBeNull();
  expect(calculate('(1/0)^0', new Date(), 'Asia/Seoul')).toBeNull();
});
