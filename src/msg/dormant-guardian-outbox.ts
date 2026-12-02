import { Database } from 'bun:sqlite';
import { DORMANT_REPLY_TIMEOUT_MS, dormantGuardianRunId } from './dormant-guardian-policy.js';

/**
 * Persistence primitives only. The caller must enqueue in the SAME transaction as
 * the original message and run its dispatch adapter with runId as idempotency key.
 * This module deliberately does not connect itself to the production ledger.
 */
export function installDormantGuardianOutbox(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS dormant_guardian_outbox (
    message_id INTEGER PRIMARY KEY,
    original_recipient TEXT NOT NULL,
    run_id TEXT NOT NULL UNIQUE,
    deadline_ms INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending', 'running', 'replied', 'escalated')),
    op_card_id INTEGER
  )`);
}

/** Invoke inside the transaction that creates the original message. */
export function enqueueDormantGuardian(db: Database, messageId: number, recipient: string, createdAtMs: number): void {
  if (!recipient.trim() || !Number.isSafeInteger(createdAtMs) || !Number.isSafeInteger(createdAtMs + DORMANT_REPLY_TIMEOUT_MS)) throw new Error('invalid dormant request');
  const runId = dormantGuardianRunId(messageId);
  db.query(`INSERT INTO dormant_guardian_outbox(message_id, original_recipient, run_id, deadline_ms, state)
    VALUES (?, ?, ?, ?, 'pending') ON CONFLICT(message_id) DO NOTHING`).run(messageId, recipient, runId, createdAtMs + DORMANT_REPLY_TIMEOUT_MS);
  const row = db.query('SELECT original_recipient, run_id, deadline_ms FROM dormant_guardian_outbox WHERE message_id = ?').get(messageId) as { original_recipient: string; run_id: string; deadline_ms: number };
  if (row.original_recipient !== recipient || row.run_id !== runId || row.deadline_ms !== createdAtMs + DORMANT_REPLY_TIMEOUT_MS) throw new Error('conflicting dormant request identity');
}

export interface DormantGuardianWork {
  messageId: number;
  recipient: string;
  runId: string;
  deadlineMs: number;
  action: 'dispatch' | 'escalate';
}

/** Recover pending dispatches and overdue requests after a worker restart.
 * Dispatch still requires an idempotent adapter keyed by runId; reading is not a claim. */
export function listDormantGuardianWork(db: Database, nowMs: number): DormantGuardianWork[] {
  if (!Number.isSafeInteger(nowMs)) throw new Error('invalid clock');
  const rows = db.query(`SELECT message_id, original_recipient, run_id, deadline_ms, state
    FROM dormant_guardian_outbox
    WHERE (state = 'pending') OR (state = 'running' AND deadline_ms <= ?)
    ORDER BY deadline_ms, message_id`).all(nowMs) as Array<{
      message_id: number; original_recipient: string; run_id: string; deadline_ms: number; state: string;
    }>;
  return rows.map(row => ({
    messageId: row.message_id, recipient: row.original_recipient, runId: row.run_id,
    deadlineMs: row.deadline_ms, action: row.deadline_ms <= nowMs ? 'escalate' : 'dispatch',
  }));
}

/** Only set running after the idempotent external dispatcher confirms acceptance. */
export function markDormantDispatched(db: Database, messageId: number): boolean {
  return db.query("UPDATE dormant_guardian_outbox SET state = 'running' WHERE message_id = ? AND state = 'pending'").run(messageId).changes === 1;
}

/** Invoke in the same transaction that persists a validated guardian reply, not an ack. */
export function recordDormantReply(db: Database, messageId: number): boolean {
  return db.query("UPDATE dormant_guardian_outbox SET state = 'replied' WHERE message_id = ? AND state IN ('pending', 'running')").run(messageId).changes === 1;
}

/**
 * The callback must insert the OP card on this same SQLite connection, without
 * external side effects. Reply creation must also use an immediate transaction
 * on this database; SQLite then serializes reply and deadline arbitration.
 */
export function escalateDormantOnce(db: Database, messageId: number, nowMs: number, insertCard: () => number): boolean {
  if (!Number.isSafeInteger(nowMs)) throw new Error('invalid clock');
  return db.transaction(() => {
    const row = db.query("SELECT state, deadline_ms FROM dormant_guardian_outbox WHERE message_id = ?").get(messageId) as { state: string; deadline_ms: number } | null;
    if (!row || !['pending', 'running'].includes(row.state) || nowMs < row.deadline_ms) return false;
    const cardId = insertCard();
    if (!Number.isSafeInteger(cardId) || cardId <= 0) throw new Error('invalid OP card id');
    const changed = db.query("UPDATE dormant_guardian_outbox SET state = 'escalated', op_card_id = ? WHERE message_id = ? AND state IN ('pending', 'running')").run(cardId, messageId).changes;
    if (changed !== 1) throw new Error('dormant escalation lost arbitration');
    return true;
  }).immediate();
}
