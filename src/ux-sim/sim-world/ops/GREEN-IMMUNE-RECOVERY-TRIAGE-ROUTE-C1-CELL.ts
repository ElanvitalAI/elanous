import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-IMMUNE-RECOVERY-TRIAGE-ROUTE-C1-CELL', title: 'C1-CELL recovery triage',
  async run({ universeRoot: root, seed }) {
    const now = 1_766_000_000_000 + seed * 10_000;
    const id = recordFailure('isolated cell-supply', { handoff: 'cell-supply', kind: 'loop', ref: 'supply-refill' }, root, now);
    await sweepFailures(root, now + 2);
    const box = openMsgStore(join(root, 'msg/messages.db'));
    try { assert.equal(box.findByProvenanceKey(`failure:${id}:handoff:1`)?.to, 'BRD', 'isolated cell-supply'); } finally { box.close(); }
    return { ok: true };
  },
}];
