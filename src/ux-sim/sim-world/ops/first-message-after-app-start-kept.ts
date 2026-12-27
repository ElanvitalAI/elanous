import assert from 'node:assert/strict';
import { firstMessageTrial } from '../../../../apps/pwa/src/lib/first-message-sim';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-MESSAGE-AFTER-APP-START-KEPT',
  title: 'First startup message waits for connection',
  async run(ctx) {
    for (let trial = 0; trial < 3; trial++) {
      const result = await firstMessageTrial();
      assert.deepEqual(result.waiting, ['hello before connection'], 'message remains visible before connection');
      assert.equal(result.before, 0, 'no send before connection');
      assert.deepEqual(result.sent, ['hello before connection'], 'exactly one send after connection');
      assert.equal(result.replies, 1, 'exactly one reply');
      assert.equal(result.afterRepeat, 1, 'repeated ready does not send again');
      ctx.recorder.event('first-message-trial', { trial: trial + 1, ...result });
    }
    return { ok: true };
  },
}];
