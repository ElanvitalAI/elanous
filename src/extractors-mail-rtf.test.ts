import { expect, test } from 'bun:test';
import { decompressMailRtf, mailRtfText } from './extractors-mail-rtf.js';

function container(body: Buffer, magic: number, rawSize: number): Buffer {
  const header = Buffer.alloc(16);
  header.writeUInt32LE(body.length + 12, 0);
  header.writeUInt32LE(rawSize, 4);
  header.writeUInt32LE(magic, 8);
  return Buffer.concat([header, body]);
}

test('compressed literal rich text becomes readable text', () => {
  const rtf = Buffer.from('{\\rtf1 hello\\par world}', 'ascii');
  const chunks: Buffer[] = [];
  for (let i = 0; i < rtf.length; i += 8) chunks.push(Buffer.concat([Buffer.from([0]), rtf.subarray(i, i + 8)]));
  expect(mailRtfText(decompressMailRtf(container(Buffer.concat(chunks), 0x75465a4c, rtf.length)))).toBe('hello\nworld');
});

test('resource bound accepts the limit and rejects oversized and unknown containers', () => {
  const atLimit = Buffer.alloc(10 * 1024 * 1024);
  expect(decompressMailRtf(container(atLimit, 0x414c454d, atLimit.length)).length).toBe(10 * 1024 * 1024);
  expect(() => decompressMailRtf(container(Buffer.alloc(0), 0x414c454d, 10 * 1024 * 1024 + 1))).toThrow('Invalid compressed rich text size');
  expect(decompressMailRtf(container(Buffer.alloc(0), 0x414c454d, 0)).length).toBe(0);
  expect(() => decompressMailRtf(container(Buffer.alloc(0), 0, 0))).toThrow('Unknown compressed rich text format');
});

test('uncompressed rich text supports unicode and rejects truncation', () => {
  const rtf = Buffer.from('{\\rtf1 \\uc1\\u54620?\\u44544?}', 'ascii');
  expect(mailRtfText(decompressMailRtf(container(rtf, 0x414c454d, rtf.length)))).toBe('한글');
  expect(mailRtfText(Buffer.from("{\\rtf1\\ansi\\ansicpg949 \\'c7\\'d1\\'b1\\'db}", 'ascii'))).toBe('한글');
  expect(() => decompressMailRtf(container(Buffer.alloc(0), 0x75465a4c, 3))).toThrow('Truncated');
});
