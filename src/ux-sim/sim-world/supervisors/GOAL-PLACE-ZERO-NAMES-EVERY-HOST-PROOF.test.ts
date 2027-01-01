import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-PLACE-ZERO-NAMES-EVERY-HOST-PROOF.js';
import { setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

test('a zero placement tick names the hosts and their reasons', async () => {
  expect(await simWorldScenarios[0]!.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
});
