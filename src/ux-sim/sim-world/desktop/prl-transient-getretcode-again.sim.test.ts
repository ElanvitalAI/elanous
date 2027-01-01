import { expect, test } from 'bun:test';
import { exerciseGetRetCodeAgain } from './prl-transient-getretcode-again.js';

test('PRL-TRANSIENT-GETRETCODE-AGAIN: bounded retry only for idempotent calls', () => {
  expect(exerciseGetRetCodeAgain()).toEqual({ check: 'retried', mutation: 'sent-once', exhaustion: 'reported', other: 'sent-once' });
});
