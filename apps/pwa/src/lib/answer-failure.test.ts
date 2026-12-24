import { expect, test } from 'bun:test';
import { TURN_FAILURE_KINDS } from '../../../../src/acp/turn-failure';
import { answerFailureWords, failureKindOf } from './answer-failure';

test('every kind has its own words in both languages, without an address or a number', () => {
  for (const korean of [true, false]) {
    const words = TURN_FAILURE_KINDS.map((kind) => answerFailureWords(kind, korean));
    expect(new Set(words).size).toBe(TURN_FAILURE_KINDS.length);
    // Only the kinds that came from a code speak of the person who gave it.
    TURN_FAILURE_KINDS.forEach((kind, i) => expect(/person who gave|준 분/.test(words[i]!)).toBe(kind.startsWith('code-')));
    for (const text of words) { expect(text).not.toMatch(/\d|https?:/); expect(/[가-힣]/.test(text)).toBe(korean); }
  }
  expect(answerFailureWords('toString', false)).toBe(answerFailureWords(undefined, false));
});

test('the kind is read from the failed request', () => {
  expect(failureKindOf(Object.assign(new Error('Internal error'), { data: { failure: 'busy' } }))).toBe('busy');
  expect(failureKindOf(new Error('socket closed'))).toBeUndefined();
});
