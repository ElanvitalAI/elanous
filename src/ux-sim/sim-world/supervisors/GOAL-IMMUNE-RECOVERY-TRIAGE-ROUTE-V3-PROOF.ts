import { strict as assert } from 'node:assert';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const concurrent: SimWorldScenario = {
  id: 'immune-triage-concurrent-supply', title: 'Concurrent supply reports retain one SUPPLY-owned incident and handoff',
  async run({ universeRoot: root }) {
    const now = Date.now();
    const report = { kind: 'loop', ref: 'supply-refill', handoff: 'cell-supply' } as const;
    const [a, b] = await Promise.all([
      submitFailure('Synthetic drained supply', report, root, now),
      submitFailure('Synthetic drained supply', report, root, now),
    ]);
    await sweepFailures(root, now);
    assert.equal(a.id, b.id);
    const rows = failures(root);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.count, 2);
    assert.equal(rows[0]!.owner, 'SUPPLY');
    assert.equal(rows[0]!.handoffTo, 'SUPPLY');
    assert.equal(rows[0]!.handoffAttempt, 1);
    assert.equal(rows[0]!.cell, undefined);
    const store = openMsgStore(join(root, 'msg/messages.db'));
    try {
      assert.equal(store.list('SUPPLY').length, 1);
      assert.equal(store.list('BRD')[0]!.id, store.list('SUPPLY')[0]!.id);
      assert.deepEqual(store.list('SUPPLY')[0]!.refs, ['failure:' + a.id]);
    } finally { store.close(); }
    return { ok: true };
  },
};
const timeout: SimWorldScenario = {
  id: 'immune-triage-stale-alias-timeout', title: 'An unanswered legacy handoff retries to fallback body COS and closes without another incident',
  async run({ universeRoot: root }) {
    const now = Date.now();
    const delay = opsNumber('failure-inbox.yaml#failure_structural_min', root) * 60000;
    const row = await submitFailure('Synthetic unanswered supply',
      { kind: 'loop', ref: 'supply-refill', handoff: 'cell-supply' }, root, now);
    // Durable pre-repair state: the old seat address and HEAL ownership survive a restart.
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...row, owner: 'HEAL', handoffTo: 'BRD' }) + '\n');
    await sweepFailures(root, now + delay);
    const retried = failures(root)[0]!;
    // IMMUNE-내부 문서: SUPPLY never acknowledged attempt 1 → attempt 2 goes to fallback level 1.
    assert.equal(retried.owner, 'COS');
    assert.equal(retried.handoffTo, 'COS');
    assert.equal(retried.handoffAttempt, 2);
    const store = openMsgStore(join(root, 'msg/messages.db'));
    try {
      const current = store.findByProvenanceKey(`failure:${row.id}:handoff:2`)!;
      assert.equal(current.to, 'COS');
      assert.ok(store.list('COS').some(m => m.id === current.id));
      await closeFailure(row.id, 'test green synthetic-supply-repair', root, now + delay + 1);
      await sweepFailures(root, now + delay * 2);
      assert.equal(failures(root).length, 1);
      assert.equal(failures(root)[0]!.status, 'closed');
      assert.equal(failures(root)[0]!.owner, 'COS');
      assert.equal(failures(root)[0]!.handoffAttempt, 2);
      assert.equal(store.list('SUPPLY').length, 0);
      assert.equal(store.list('COS').length, 0);
    } finally { store.close(); }
    return { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [concurrent, timeout, {
  id: 'GOAL-IMMUNE-RECOVERY-TRIAGE-ROUTE-V3-PROOF', title: 'Supply ownership survives concurrent reports and stale handoff timeout',
  async run(ctx) {
    for (const scene of [concurrent, timeout]) await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
    return { ok: true };
  },
}];
