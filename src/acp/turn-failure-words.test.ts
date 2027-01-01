import { expect, test } from 'bun:test';
import { answerFailureWords, TURN_FAILURE_KINDS } from './turn-failure-words';
import { TURN_FAILURE_KINDS as serverKinds } from './turn-failure';

test('the page and server share the failure kinds and unknown remains a failure', () => {
  expect(TURN_FAILURE_KINDS).toEqual(['not-open', 'code-not-allowed', 'code-spent', 'code-ended', 'not-allowed', 'spent', 'sign-in', 'busy', 'offline', 'too-long', 'blocked', 'unknown']);
  expect(serverKinds).toBe(TURN_FAILURE_KINDS);
  expect(answerFailureWords('nonsense', false)).toBe('The answer could not be made. Send it again. If it keeps failing, connect another AI in Settings.');
});
