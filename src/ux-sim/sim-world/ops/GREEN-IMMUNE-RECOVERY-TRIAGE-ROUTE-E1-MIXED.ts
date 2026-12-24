import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-IMMUNE-RECOVERY-TRIAGE-ROUTE-E1-MIXED', title: 'E1-MIXED recovery triage',
  async run({ universeRoot: root, seed }) {
    const now = 1_766_000_000_000 + seed * 10_000;
    const routes = [
      { handoff: 'cell-supply', kind: 'loop', ref: 'supply-refill', to: 'BRD' },
      { handoff: 'hand-assignment', kind: 'other', ref: 'hand-assignment', to: 'DSP' },
      { handoff: 'resource-lease', kind: 'vm', ref: 'resource-lease', to: 'GUARDIAN' },
    ] as const;
    const ids = routes.map(r => recordFailure(`mixed ${r.handoff}`, r, root, now));
    await sweepFailures(root, now + 2);
    const box = openMsgStore(join(root, 'msg/messages.db'));
    try {
      for (const [i, r] of routes.entries())
        assert.deepEqual(box.list(r.to).map(m => m.refs), [[`failure:${ids[i]}`]], `mixed ${r.handoff}`);
    } finally { box.close(); }
    return { ok: true };
  },
}];
