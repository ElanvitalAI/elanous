import { expect, test } from 'bun:test';
import { NO_LIMIT_TALK, PROGRESS_NOTE, progressNoteDue } from './progress-note.js';

test('a person who waits hears the findings again and again, and a machine turn is left alone', () => {
  const rounds = Array.from({ length: 40 }, (_, i) => i + 1);
  expect(rounds.filter((r) => progressNoteDue(r, true))).toEqual([12, 24, 36]); // 출처: 내부 문서 `CONDUCTOR` (three notes in forty rounds)
  expect(rounds.filter((r) => progressNoteDue(r, false))).toEqual([]);
  expect(progressNoteDue(0, true)).toBe(false);
});
test('the notes ask for findings and for going on, and never for a talk about limits', () => {
  expect(PROGRESS_NOTE).toContain('what you have found so far');
  expect(PROGRESS_NOTE).toContain('Do not ask whether to go on');
  expect(NO_LIMIT_TALK).toContain('do not ask to be asked again');
});
