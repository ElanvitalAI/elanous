// kit/mail-door — «who really spoke»: a seat's own turn vs an automatic door that posts in its name (OP-SILENCE-TURN-MAIL · 11-29 P0).
//
// S: op-silence-absent («no mail FROM OP for 20 min ⊕ unread») counted every row with sender OP. 78 % of OP's mail in the flow sim
//    (and most of the live ledger: [SEAT-ASSIGN] · [OP · pull] · 연방 공보 · pulse · idle-with-work wakes) is posted by loops in
//    OP's name, so an eln OP stuck two hours in one turn still «spoke» every few minutes and the absence never fired.
// A: every row records the door that posted it (`msg_messages.door`, NULL = a seat/session turn or an older binary). A door is
//    named once at the automation entry — the trigger tick, a loop cron, every graph-runner cmd child (env ELANOUS_MSG_DOOR,
//    inherited by its children) — or explicitly by an in-process door (OP's wake door). The outer entry wins in a process;
//    the graph runner names each cmd child after its graph. Silence predicates read only turn mail (`door IS NULL`).
// 세 얼굴: 관측 = `door` on every message row (msg list --json) · 판단 = lastTurnMailAt · 수복 = the absent trigger's wake.
import type { Database } from 'bun:sqlite';

/** The env a process (and its children) carries while it is an automatic door. */
export const MAIL_DOOR_ENV = 'ELANOUS_MSG_DOOR';

const DOOR = /^[\w.:@/-]{1,80}$/u;

/** A door id as stored: trimmed, one token (word chars and . : @ / -), at most 80 chars · anything else = none. */
export function normalizeMailDoor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  return DOOR.test(v) ? v : undefined;
}

/** The door a post records: the caller's explicit door, else the process door from the env, else none (a turn). */
export function mailDoorOf(explicit?: string, env: Record<string, string | undefined> = process.env): string | undefined {
  return normalizeMailDoor(explicit) ?? normalizeMailDoor(env[MAIL_DOOR_ENV]);
}

/** Name this process an automatic door (and every child it spawns). An outer door already set is kept. Returns the door in force. */
export function enterMailDoor(id: string, env: Record<string, string | undefined> = process.env): string {
  const current = normalizeMailDoor(env[MAIL_DOOR_ENV]);
  if (current) return current;
  const door = normalizeMailDoor(id);
  if (!door) throw new Error(`mail door id must be one token of word chars and . : @ / - (got ${JSON.stringify(id)})`);
  env[MAIL_DOOR_ENV] = door;
  return door;
}

/**
 * Epoch ms of the newest TURN mail from `from` (of `kind`, when given) — rows an automatic door posted are skipped.
 * A ledger written before the `door` column existed has only turn rows. null = no such mail.
 */
export function lastTurnMailAt(db: Database, from: string, kind?: string): number | null {
  const hasDoor = (db.query("SELECT COUNT(*) AS n FROM pragma_table_info('msg_messages') WHERE name = 'door'").get() as { n: number }).n > 0;
  const where = ['sender = ?', ...(kind ? ['kind = ?'] : []), ...(hasDoor ? ['door IS NULL'] : [])].join(' AND ');
  const row = db.query(`SELECT created_at FROM msg_messages WHERE ${where} ORDER BY id DESC LIMIT 1`).get(...(kind ? [from, kind] : [from])) as { created_at: string } | null;
  if (!row) return null;
  const at = Date.parse(row.created_at);
  return Number.isFinite(at) ? at : null;
}

// MAIL-DEAD-ADDRESS-GUARD — the address book (addresses.yaml): refuse / forward at the store's write path.
export * from './addresses.js';
