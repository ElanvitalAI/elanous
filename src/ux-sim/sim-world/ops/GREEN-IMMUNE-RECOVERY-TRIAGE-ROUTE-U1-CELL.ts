import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { submitFailure } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-IMMUNE-RECOVERY-TRIAGE-ROUTE-U1-CELL', title: 'U1-CELL recovery triage',
  async run({ universeRoot: root, seed }) {
    const now = 1_766_000_000_000 + seed * 10_000;
    const failure = await submitFailure('intake cell-supply', { handoff: 'cell-supply', kind: 'loop', ref: 'supply-refill' }, root, now);
    const box = openMsgStore(join(root, 'msg/messages.db'));
    try {
      const message = box.findByProvenanceKey(`failure:${failure.id}:handoff:1`);
      assert.equal(message?.to, 'BRD', 'intake cell-supply');
      assert.deepEqual(message?.refs, [`failure:${failure.id}`], 'failure id cell-supply');
    } finally { box.close(); }
    return { ok: true };
  },
}];
