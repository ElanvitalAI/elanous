import { existsSync } from 'node:fs';
import type { Database } from 'bun:sqlite';
import { canonicalMessageAddress } from './msg-address.js';
import { defaultMsgStorePath } from './msg-path.js';
import { openLedgerReadOnly } from './ledger-read-only.js';

export const MSG_BUSY_TIMEOUT_MS = 5_000;

export function hasGroupMembershipTable(db: Database): boolean {
  return (db.query("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'msg_group_memberships'")
    .get() as { count: number }).count > 0;
}
export function hasMessageAckTable(db: Database): boolean {
  return (db.query("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'msg_message_acks'").get() as { count: number }).count > 0;
}
export function hasEnvelopeMetadata(db: Database): boolean {
  return (db.query("SELECT COUNT(*) AS count FROM pragma_table_info('msg_messages') WHERE name = 'expires_at'").get() as { count: number }).count > 0;
}
/**
 * MSG-LEDGER-RETENTION-INDEX ② — 미읽음 팔(direct · ALL 방송 · group:*): UNION SELECT 로 나눈다.
 * 각 팔은 (recipient, id, sender, expires_at) 커버 색인을 타고 들어가 OR 절 전수 행 훑기가 없다.
 * UNION 은 id 가 팔마다 배타적이라(수신자가 단일값) 중복 제거 비용 없이 legacy OR 술어와 동치다.
 */
export function unreadArmsOn(db: Database, to: string, after?: number): { sql: string; params: Array<string | number> } {
  const recipient = canonicalMessageAddress(to);
  if (recipient === 'ALL') throw new Error('ALL is a broadcast topic, not a recipient');
  const hasAcks = hasMessageAckTable(db);
  const hasMetadata = hasEnvelopeMetadata(db);
  const hasGroups = hasGroupMembershipTable(db);
  const expiry = hasMetadata ? "AND (m.expires_at IS NULL OR julianday(m.expires_at) > julianday('now'))" : '';
  const ack = hasAcks ? 'AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = ?)' : '';
  const bound = after === undefined ? 'COALESCE((SELECT last_id FROM msg_cursors WHERE recipient = ?), 0)' : '?';
  const boundParams: Array<string | number> = after === undefined ? [recipient] : [after];
  const arms = [
    `SELECT m.id AS id, m.created_at AS created_at FROM msg_messages m
      WHERE m.id > ${bound} AND m.recipient = ? ${expiry} ${ack}`,
    `SELECT m.id AS id, m.created_at AS created_at FROM msg_messages m
      WHERE m.recipient = 'ALL' AND m.sender <> ? AND m.id > ${bound} ${expiry} ${ack}`,
  ];
  const params: Array<string | number> = [
    ...boundParams, recipient, ...(hasAcks ? [recipient] : []),
    recipient, ...boundParams, ...(hasAcks ? [recipient] : []),
  ];
  if (hasGroups) {
    arms.push(`SELECT m.id AS id, m.created_at AS created_at FROM msg_messages m
      JOIN msg_group_memberships gm ON gm.address = m.recipient AND gm.seat = ?
      WHERE m.id > gm.joined_after_id AND (gm.left_after_id IS NULL OR m.id <= gm.left_after_id)
        AND m.id > ${bound} ${expiry} ${ack}`);
    params.push(recipient, ...boundParams, ...(hasAcks ? [recipient] : []));
  }
  return { sql: arms.join(' UNION '), params };
}

export function unreadCountOn(db: Database, to: string): number {
  // MSG-LEDGER-RETENTION-INDEX ② — UNION 팔로 센다(각 팔은 (recipient, id) 커버 색인만 탄다).
  const arms = unreadArmsOn(db, to);
  return (db.query(`SELECT COUNT(*) AS count FROM (${arms.sql})`).get(...arms.params) as { count: number }).count;
}

/** Observe one recipient without creating a store or advancing its acknowledgement. */
export function readUnreadCount(recipient: string, path: string = defaultMsgStorePath()): number | null {
  const to = canonicalMessageAddress(recipient);
  if (to === 'ALL') throw new Error('ALL is a topic, not a recipient');
  if (!existsSync(path)) return null;
  // Without a busy wait a reader fails at once while any writer commits (11-18: «database is locked» every few seconds).
  const db = openLedgerReadOnly(path, MSG_BUSY_TIMEOUT_MS);
  try { return unreadCountOn(db, to); }
  finally { db.close(); }
}
