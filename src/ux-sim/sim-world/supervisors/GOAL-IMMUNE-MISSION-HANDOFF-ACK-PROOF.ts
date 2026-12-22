import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { failures, submitFailure, sweepFailures, requestFleetHeal, recordHealResult } from '../../../kit/failure-inbox/index.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

// No process launch changes: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-MISSION-HANDOFF-ACK-PROOF', title: 'Silent repair recipient causes exactly one durable rehandoff',
  async run({ universeRoot: root }) {
    const start = Date.parse('2026-12-21T00:00:00Z');
    const policy = parse(readFileSync(join(policiesDir(), 'immune.yaml'), 'utf8')).repair_handoff;
    const deadline = start + policy.ack_after_min * 60_000;
    const silent = await submitFailure('Synthetic repair recipient silence', { kind: 'host', ref: 'sim-silent' }, root, start);
    const acked = await submitFailure('Synthetic repair acknowledged', { kind: 'host', ref: 'sim-acked' }, root, start);
    const completed = await submitFailure('Synthetic repair completed', { kind: 'host', ref: 'sim-complete' }, root, start);
    await sweepFailures(root, start);
    const fleet = requestFleetHeal(root, start, 'Synthetic fleet repair', 'No ready capacity');
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    const key = (id: string) => 'failure:' + id + ':HEAL';
    try {
      for (const id of [silent.id, acked.id, completed.id, fleet]) {
        const original = mail.findByProvenanceKey(key(id));
        assert.ok(original, 'A repair must reach the recipient inbox');
        assert.equal(original.to, 'HEAL');
        assert.equal(original.needsAck, true);
      }
      mail.ackMessage('HEAL', mail.findByProvenanceKey(key(acked.id))!.id);
      mail.ackMessage('HEAL', mail.findByProvenanceKey(key(fleet))!.id);
      recordHealResult(root, completed.id, start + 1, 'host ready simulated', 'ready', completed.count);
      await sweepFailures(root, deadline - 1);
      assert.equal(mail.findByProvenanceKey(key(silent.id) + ':unacknowledged'), null);
      await sweepFailures(root, deadline);
      const retry = mail.findByProvenanceKey(key(silent.id) + ':unacknowledged');
      assert.ok(retry, 'Silence must trigger rehandoff at the policy deadline');
      assert.equal(retry.to, policy.recovery_owner);
      assert.ok(retry.refs?.includes('handoff:' + mail.findByProvenanceKey(key(silent.id))!.id));
      // Reopen the stores through another sweep: durable deduplication, not a process-local flag.
      await sweepFailures(root, deadline + 60_000);
      assert.equal(mail.findByProvenanceKey(key(silent.id) + ':unacknowledged')!.id, retry.id);
      for (const id of [acked.id, completed.id, fleet]) assert.equal(mail.findByProvenanceKey(key(id) + ':unacknowledged'), null);
      const rows = mail.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE body LIKE 'Repair handoff %'").get() as { n: number };
      assert.equal(rows.n, 1);
      assert.equal(failures(root).find(r => r.id === silent.id)!.closed, undefined, 'Rehandoff is not a repair proof');
    } finally { mail.close(); }
    return { ok: true };
  },
}];
