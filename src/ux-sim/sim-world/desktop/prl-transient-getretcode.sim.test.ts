import { expect, test } from 'bun:test';
import { exerciseGetRetCode } from './prl-transient-getretcode.js';

test('PRL-TRANSIENT-GETRETCODE: GetRetCode right after resume fails closed without retry · GetResult remains transient', () => {
  expect(exerciseGetRetCode()).toEqual({ check: 'thrown', mkdir: 'thrown', other: 'thrown', exec: 'not-retried' });
});
