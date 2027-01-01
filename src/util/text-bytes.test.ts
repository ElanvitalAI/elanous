import { expect, test } from 'bun:test';
import { decodeText } from './text-bytes.js';

test('decodes Korean Excel text and both UTF-16 byte orders', () => {
  expect(decodeText(Buffer.from('8c63', 'hex'))).toEqual({ text: '똠', encoding: 'cp949' });
  expect(decodeText(Buffer.from('efbbbfed959c', 'hex'))).toEqual({ text: '한', encoding: 'utf-8' });
  expect(decodeText(Buffer.from('fffe5cd5', 'hex'))).toEqual({ text: '한', encoding: 'utf-16le' });
  expect(decodeText(Buffer.from('feffd55c', 'hex'))).toEqual({ text: '한', encoding: 'utf-16be' });
  expect(decodeText(Buffer.alloc(0))).toEqual({ text: '', encoding: 'utf-8' });
});

test('truncated byte sequences never leave a broken character or change UTF-8 to CP949', () => {
  expect(decodeText(Buffer.from('61ed95', 'hex'), true)).toEqual({ text: 'a', encoding: 'utf-8' });
  expect(decodeText(Buffer.from('8c638c', 'hex'), true)).toEqual({ text: '똠', encoding: 'cp949' });
  expect(decodeText(Buffer.from('fffe5cd53d', 'hex'), true)).toEqual({ text: '한', encoding: 'utf-16le' });
  expect(decodeText(Buffer.from('fffe5cd53dd8', 'hex'), true)).toEqual({ text: '한', encoding: 'utf-16le' });
});
