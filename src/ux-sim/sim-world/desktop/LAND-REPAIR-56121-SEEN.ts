import assert from 'node:assert/strict';
import { offlineCommandTrial } from '../../../../apps/pwa/src/lib/first-message-sim';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-56121-SEEN',
  title: 'In-app commands run while disconnected, daemon commands explain in screen language, and normal messages send once',
  async run(ctx) {
    for (const language of ['ko-KR', 'en-US']) {
      const result = await offlineCommandTrial(language);
      assert.equal(result.helpShown, true, ':help must run immediately while disconnected');
      assert.deepEqual(result.helpErrors, [], ':help must not show an error toast');
      assert.deepEqual(result.waiting, ['hello offline'], 'normal message waits in queue');
      assert.equal(result.afterClear, 0, ':clear runs immediately even while a message is waiting');
      assert.equal(result.statusErrors.includes(result.expectedReason), true, `expected localized reason for ${language}: ${result.expectedReason}`);
      assert.equal(result.restoredStatus, ':status', 'rejected command returns to the input');
      assert.deepEqual(result.sent, ['hello offline'], 'waiting message sends once on reconnect');
      assert.equal(result.afterRepeat, 1, 'repeated ready does not send again');
    }
    ctx.recorder.event('land-repair.56121.seen', { locales: ['ko-KR', 'en-US'] });
    return { ok: true };
  },
}];
