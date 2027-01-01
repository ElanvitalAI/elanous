import { expect, test } from 'bun:test';
import { transformMarkdownTable } from './markdown-table';

const before = '앞\r\n| Name | 값 |\r\n| --- | --- |\r\n| old | x |\r\n뒤\n';
const start = before.indexOf('| Name');
const end = before.indexOf('뒤');

test('edits and inserted rows escape pipes and align Korean by display width without changing surrounding bytes', () => {
  expect(transformMarkdownTable(before, start, end, [
    { kind: 'edit', row: 1, column: 0, value: '한|글' },
    { kind: 'insert', row: 2, cells: ['ABC', '나|z'] },
  ])).toBe('앞\r\n| Name  | 값   |\r\n| ----- | ---- |\r\n| 한\\|글 | x    |\r\n| ABC   | 나\\|z |\r\n뒤\n');
});

test('rejects invalid tables and edits instead of changing unrelated text', () => {
  expect(() => transformMarkdownTable('not a table', 0, 11, [])).toThrow();
  expect(() => transformMarkdownTable(before, start, end, [{ kind: 'edit', row: 9, column: 0, value: '' }])).toThrow();
});

test('existing escaped pipes stay escaped on a second transformation', () => {
  const source = '| A | B |\n| --- | --- |\n| x\\|y | 한 |\n';
  const once = transformMarkdownTable(source, 0, source.length, []);
  expect(once).toBe('| A   | B   |\n| --- | --- |\n| x\\|y | 한  |\n');
  expect(transformMarkdownTable(once, 0, once.length, [])).toBe(once);
});
