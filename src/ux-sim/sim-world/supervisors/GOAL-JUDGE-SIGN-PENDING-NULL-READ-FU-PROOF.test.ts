import { test } from 'bun:test';
import { provePending } from './GOAL-JUDGE-SIGN-PENDING-NULL-READ-FU-PROOF.js';

for (const write of ['ok', 'lost-ack', 'failed'] as const) {
  for (const read of ['null', 'throw'] as const) {
    test(`judge sign ${write}, confirmation ${read} across restart`, () => provePending(write, read));
  }
}

test('committed sign with expired budget and null confirmation posts a card before deferral', () =>
  provePending('expired', 'null'));
