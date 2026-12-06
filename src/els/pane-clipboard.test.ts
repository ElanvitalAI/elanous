// ELS-DRAG-COPY (대표 12-06 10:3x «els 마우스 드래그 시 클립보드 복사가 동작 안 함»): a pane program that takes the mouse copies
// its own drag selection with an OSC 52 write into its terminal; the scanner finds that write in the pane's output.
// Expectations are literals.
import { expect, test } from 'bun:test';
import { createOsc52Scanner } from './pane-clipboard.js';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

test('a BEL- or ST-terminated OSC 52 write in the output is the copied text; the rest of the output is not', () => {
  const scan = createOsc52Scanner();
  expect(scan.feed(`plain\u001b[1mbold\u001b]52;c;${b64('hello')}\u0007more`)).toEqual(['hello']);
  expect(scan.feed(`\u001b]52;;${b64('선택 영역')}\u001b\\`)).toEqual(['선택 영역']);
  expect(scan.feed('no sequence here')).toEqual([]);
});

test('a write split across output chunks (even inside its introducer) is held until it ends', () => {
  const scan = createOsc52Scanner();
  expect(scan.feed('abc\u001b]5')).toEqual([]);
  expect(scan.feed(`2;c;${b64('split ').slice(0, 3)}`)).toEqual([]);
  expect(scan.feed(`${b64('split ').slice(3)}\u0007`)).toEqual(['split ']);
});

test('a clipboard read (?) and an empty write copy nothing; two writes in one chunk are both copied', () => {
  const scan = createOsc52Scanner();
  expect(scan.feed('\u001b]52;c;?\u0007\u001b]52;c;\u0007')).toEqual([]);
  expect(scan.feed(`\u001b]52;c;${b64('one')}\u0007x\u001b]52;p;${b64('two')}\u0007`)).toEqual(['one', 'two']);
});

test('a write cut off by a new sequence (even another OSC 52) is dropped and the next write is still copied; non-base64 copies nothing', () => {
  const scan = createOsc52Scanner();
  expect(scan.feed(`\u001b]52;c;${b64('lost')}\u001b]52;c;${b64('kept')}\u0007`)).toEqual(['kept']);
  expect(scan.feed(`\u001b]52;c;${b64('cut')}\u001b[31mred\u001b]52;c;${b64('next')}\u001b\\`)).toEqual(['next']);
  expect(scan.feed('\u001b]52;c;not base64!\u0007')).toEqual([]);
  expect(scan.feed(`\u001b]52;c;${b64('st split')}\u001b`)).toEqual([]);
  expect(scan.feed('\\')).toEqual(['st split']);
});

test('base64 must be canonical: bad padding copies nothing; padded and unpadded writes both copy', () => {
  const scan = createOsc52Scanner();
  expect(scan.feed('\u001b]52;c;YQ=\u0007')).toEqual([]);
  expect(scan.feed('\u001b]52;c;YQ==\u0007\u001b]52;c;YQ\u0007')).toEqual(['a', 'a']);
});
