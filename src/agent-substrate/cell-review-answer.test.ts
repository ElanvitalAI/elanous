import { afterEach, expect, test } from 'bun:test';
import { parseCellReviewAnswer } from './cell-review-answer.js';

const savedEnv = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

const clear = 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none';

test('requires one answer for each old finding and uses the ordinary verdict parser', () => {
  const result = parseCellReviewAnswer(`${clear}\nOLD 2: still there\nOLD 1: gone src/a.ts:12`, 2);
  expect(result.valid).toBe(true);
  if (!result.valid) throw new Error(result.reason);
  expect(result.review.verdict).toBe('pass');
  expect(result.answers).toEqual([{ number: 1, status: 'gone', file: 'src/a.ts', line: 12 }, { number: 2, status: 'still there' }]);
});

test('does not accept a missing, repeated, extra or malformed answer', () => {
  for (const [text, reason] of [
    ['OLD 1: gone src/a.ts:12', 'missing old finding 2'],
    ['OLD 1: still there\nOLD 1: still there', 'unexpected or duplicate old finding 1'],
    ['OLD 3: still there', 'unexpected or duplicate old finding 3'],
    ['OLD 1: gone', 'malformed old finding answer'],
    ['OLD 1: gone src/a.ts:0', 'invalid location for old finding 1'],
  ] as const) expect(parseCellReviewAnswer(`${clear}\n${text}`, 2)).toEqual({ valid: false, reason });
});

test('rejects an unparsed verdict even when all old findings are answered', () => {
  expect(parseCellReviewAnswer('OLD 1: gone src/a.ts:12', 1).valid).toBe(false);
});

test('accepts an existing line in a measured file even outside the shown excerpt', () => {
  const answer = parseCellReviewAnswer(`${clear}\nROW C1: kept src/a.ts:12`, 0, ['C1'], [{path: 'src/a.ts', text: '1: first\n', lineCount: 12}]);
  expect(answer.valid).toBe(true);
});

test('accepts the actual contract id and measured path when they contain spaces', () => {
  const answer = parseCellReviewAnswer(`${clear}\nROW core item: kept src/my file.ts:1`, 0, ['core item'], [{path: 'src/my file.ts', text: '1: code\n', lineCount: 1}]);
  expect(answer.valid).toBe(true);
});
