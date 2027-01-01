import { describe, expect, test } from 'bun:test';
import { withLastAnswer, type LastAnswerPolicy } from '../../worker/last-answer.js';
import { extractAnswerMarker } from './harvest-outcomes.js';

const POLICY: LastAnswerPolicy = { maxChars: 500, prerequisite: [], split: [] }; // 출처: #60401 (500 = the shipped upper limit of last_answer.max_chars)
// The shapes that the fleet kept on 2026-12-28 04:14–04:28 KST: `reply` empty, the answer folded into the summary by withLastAnswer.
const kept = (answer: string): string => withLastAnswer('Error: agent exited with code 1: no-commit-after-2-nudges', answer, POLICY);

describe('the answer a failed run really keeps', () => {
  test('a bold marker is read behind the mark, behind a cell line and behind a sentence', () => {
    for (const before of ['', '칸: CELL-A\n\n', 'The requested scene cannot pass against the current product.\n\n'])
      expect(extractAnswerMarker(kept(`${before}**PRODUCT:** The shipped entry caches one opener (\`main.ts\`).`), 'PRODUCT')).toBe('PRODUCT: The shipped entry caches one opener (`main.ts`).');
  });
  test('a plain marker is read at the start and after a sentence', () => {
    expect(extractAnswerMarker(kept('PRODUCT: The shipped path goes on.'), 'PRODUCT')).toBe('PRODUCT: The shipped path goes on.');
    expect(extractAnswerMarker(kept('Nothing was changed.\nPRODUCT: The shipped path goes on.'), 'PRODUCT')).toBe('PRODUCT: The shipped path goes on.');
  });
  test('a mention, a quoted order and a machine reason are no finding', () => {
    expect(extractAnswerMarker(kept('I would write «PRODUCT:» here, but the product is fine.'), 'PRODUCT')).toBeNull();
    expect(extractAnswerMarker(kept('The product does not start.'), 'PRODUCT')).toBeNull();
    expect(extractAnswerMarker('Error: build failed. PRODUCT: missing variable', 'PRODUCT')).toBeNull();
  });
});
