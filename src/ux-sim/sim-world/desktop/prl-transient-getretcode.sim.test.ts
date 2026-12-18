import { expect, test } from 'bun:test';
import { exerciseGetRetCode } from './prl-transient-getretcode.js';

test('PRL-TRANSIENT-GETRETCODE: GetRetCode transient right after resume retries idempotent calls · other errors and exec fail closed', () => {
  expect(exerciseGetRetCode()).toEqual({ check: 'retried', mkdir: 'retried', other: 'thrown', exec: 'not-retried' });
});
