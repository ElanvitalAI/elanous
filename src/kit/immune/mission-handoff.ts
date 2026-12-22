import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { appendOnce } from '../../msg/append-once.js';
import { debug } from '../../debug/log.js';

/** Observation: recipient ack. Decision: policy deadline. Recovery: one durable owner handoff per incident. */
export function patrolRepairHandoff(root: string, row: { id: string; routed?: number }, now: number): void {
  const policy = parse(readFileSync(join(policiesDir(), 'immune.yaml'), 'utf8')).repair_handoff;
  if (!Number.isFinite(policy?.ack_after_min) || typeof policy?.recovery_owner !== 'string' || !policy.recovery_owner.trim())
    throw Error('Invalid repair handoff policy');
  const timeout = Math.max(1, Math.min(1440, policy.ack_after_min)) * 60_000;
  if (row.routed === undefined || now - row.routed < timeout) return;
  const store = openMsgStore(join(root, 'msg/messages.db'));
  try {
    // Ack inspection and deduplicated recovery mail share a transaction with recipient acknowledgements.
    store.db.transaction(() => {
      const key = 'failure:' + row.id + ':HEAL';
      const original = store.findByProvenanceKey(key);
      if (!original || store.explicitAck(original.to, original.id)) return;
      const { mail, fresh } = appendOnce(store, key + ':unacknowledged', () => ({
        from: 'RECOVERY', to: policy.recovery_owner.trim(), intent: 'request', needsAck: true,
        refs: [key, 'handoff:' + original.id],
        body: `Repair handoff ${row.id} was not acknowledged by ${original.to} within ${timeout / 60_000} minutes. Take ownership and reassign the repair. Inspect with eln fail show ${row.id}. Original message: ${original.id}.`,
      }));
      if (fresh) debug.log('immune.repair-handoff', 'reassigned', { failure: row.id, original: original.id, message: mail.id, to: mail.to });
    }).immediate();
  } finally { store.close(); }
}
