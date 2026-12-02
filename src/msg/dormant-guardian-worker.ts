import type { Database } from 'bun:sqlite';
import { escalateDormantOnce, listDormantGuardianWork, markDormantDispatched, type DormantGuardianWork } from './dormant-guardian-outbox.js';

/** Explicitly injected effects; not wired to live messages, guardian, timers or OP. */
export interface DormantGuardianEffects {
  /** MUST durably deduplicate by runId, including concurrent calls and retries. */
  dispatch(work: DormantGuardianWork): Promise<void>;
  /** Insert only in this database/transaction, no external side effects. */
  insertCard(work: DormantGuardianWork): number;
}

/** One recoverable scan. Scheduling and a durable idempotent dispatcher are caller obligations. */
export async function runDormantGuardianScan(db: Database, nowMs: number, effects: DormantGuardianEffects): Promise<Array<{ messageId: number; error: string }>> {
  const errors: Array<{ messageId: number; error: string }> = [];
  for (const work of listDormantGuardianWork(db, nowMs)) {
    try {
      if (work.action === 'escalate') {
        escalateDormantOnce(db, work.messageId, nowMs, () => effects.insertCard(work));
      } else {
        // A reply or another scan may have changed this row while an earlier
        // dispatch was awaiting. Never act on that stale snapshot.
        const current = db.query('SELECT state FROM dormant_guardian_outbox WHERE message_id = ?').get(work.messageId) as { state: string } | null;
        if (current?.state !== 'pending') continue;
        await effects.dispatch(work);
        markDormantDispatched(db, work.messageId);
      }
    } catch (error) {
      errors.push({ messageId: work.messageId, error: String(error) });
    }
  }
  return errors;
}
