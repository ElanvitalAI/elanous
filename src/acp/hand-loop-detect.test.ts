import { expect, test } from 'bun:test';
import { HandLoopDetector } from './hand-loop-detect.js';

test('detects identical consecutive tool calls, not different files', () => {
  const d = new HandLoopDetector();
  for (let i = 0; i < 4; i++) expect(d.tool('Read', { path: 'a' })).toBeNull();
  expect(d.tool('Read', { path: 'a' })).toBe('tool');
  const safe = new HandLoopDetector();
  for (let i = 0; i < 20; i++) expect(safe.tool('Read', { path: `file-${i}` })).toBeNull();
});

test('detects repeated text even across chunk boundaries', () => {
  const d = new HandLoopDetector();
  const text = 'This is a repeated sentence. ';
  expect(d.text((text.repeat(10)).slice(0, 113))).toBeNull();
  expect(d.text((text.repeat(10)).slice(113))).toBe('text');
});
