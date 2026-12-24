import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { submitFailure } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-IMMUNE-RECOVERY-TRIAGE-ROUTE-U1-BODY', title: 'U1-BODY recovery triage',
  async run({ universeRoot: root, seed }) {
    const now = 1_766_000_000_000 + seed * 10_000;
    const failure = await submitFailure('intake resource-lease', { handoff: 'resource-lease', kind: 'vm', ref: 'resource-lease' }, root, now);
    const box = openMsgStore(join(root, 'msg/messages.db'));
    try {
      const message = box.findByProvenanceKey(`failure:${failure.id}:handoff:1`);
      assert.equal(message?.to, 'GUARDIAN', 'intake resource-lease');
      assert.deepEqual(message?.refs, [`failure:${failure.id}`], 'failure id resource-lease');
    } finally { box.close(); }
    return { ok: true };
  },
}];
