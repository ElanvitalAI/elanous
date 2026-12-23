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

test('waiting for one background task is no loop until the wait limit', () => {
  let now = 0;
  const d = new HandLoopDetector({ now: () => now, waitMs: 60_000 });
  for (; now < 60_000; now += 2_500) expect(d.tool('Run manage_task', { id: 'task-1' })).toBeNull();
  expect(d.tool('Run manage_task', { id: 'task-1' })).toBe('tool');
  expect(d.tool('Run manage_task', { id: 'task-2' })).toBeNull(); // another task starts its own wait
  for (let i = 0; i < 4; i++) expect(d.tool('Read', { path: 'a' })).toBeNull();
  expect(d.tool('Read', { path: 'a' })).toBe('tool'); // any other tool keeps the plain rule
});
