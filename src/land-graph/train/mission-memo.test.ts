import { expect, test } from 'bun:test';
import { operatorMemo } from './queue.js';

test('legacy long harvest notes retain mission identity across requeue truncation', () => {
  const memo = operatorMemo('p0 head=' + 'a'.repeat(40) + ' receipt=' + 'b'.repeat(100) + ' · mission-harvest CELL');
  expect(memo).toStartWith('mission-harvest CELL');
  expect(operatorMemo(memo + ' · requeued by land train: wait')).toStartWith('mission-harvest CELL');
});
