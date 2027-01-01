import { expect, test } from 'bun:test';
import { verifiedTable } from './verified-table.js';

test('accepts only a rectangular table matching the exported UTF-8 CSV', () => {
  expect(verifiedTable(Buffer.from('\uFEFF"Name","Value"\r\n"한글","say ""hello""\nnext"'), [['Name', 'Value'], ['한글', 'say "hello"\nnext']])).toEqual([['Name', 'Value'], ['한글', 'say "hello"\nnext']]);
  expect(verifiedTable(Buffer.from('"a","b"\r\n"c","d"'), [['a', 'b'], ['c', 'd']])).toEqual([['a', 'b'], ['c', 'd']]);
  expect(verifiedTable(Buffer.from('"a","b"'), [['a', 'c']])).toBeNull();
  expect(verifiedTable(Buffer.from('"a"\r\n"b","c"'), [['a'], ['b', 'c']])).toBeNull();
  expect(verifiedTable(Buffer.from('"unterminated'), [['unterminated']])).toBeNull();
  expect(verifiedTable(Buffer.from([0xff]), [['x']])).toBeNull();
  expect(verifiedTable(Buffer.from(''), [])).toBeNull();
  expect(verifiedTable(Buffer.from('"a"\r\n'), [['a']])).toBeNull();
});
