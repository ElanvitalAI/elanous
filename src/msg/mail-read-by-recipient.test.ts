import { Database } from 'bun:sqlite';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSeatMailMessagesForSeat } from '../tui/seat-message-receipts.js';
import { MsgStore } from './msg-store.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function ledger(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mail-read-')); dirs.push(dir);
  const path = join(dir, 'messages.db');
  const store = new MsgStore(path);
  store.db.transaction(() => {
    const mail = store.db.query('INSERT INTO msg_messages(sender, recipient, body, kind, created_at) VALUES (?, ?, ?, ?, ?)');
    const receipt = store.db.query("INSERT INTO msg_receipts(message_id, recipient, state, at, source) VALUES (?, ?, 'seen', ?, 'plan')");
    const at = '2026-12-24T00:00:00.000Z';
    for (let i = 0; i < 3_000; i++) receipt.run(Number(mail.run('COS', `OTHER-${i % 40}`, 'x', 'note', at).lastInsertRowid), `OTHER-${i % 40}`, at);
    mail.run('COS', 'HAND-90', 'for the seat', 'note', at);
    mail.run('COS', 'ALL', 'for everyone', 'note', at);
    mail.run('HAND-90', 'ALL', 'its own, not shown', 'note', at);
    receipt.run(Number(mail.run('COS', 'HAND-90', 'already seen', 'note', at).lastInsertRowid), 'HAND-90', at);
    const early = Number(mail.run('COS', 'TEAM', 'before it joined', 'note', at).lastInsertRowid);
    store.db.query('INSERT INTO msg_groups(address) VALUES (?)').run('TEAM');
    store.db.query('INSERT INTO msg_group_memberships(address, seat, joined_after_id) VALUES (?, ?, ?)').run('TEAM', 'HAND-90', early);
    mail.run('COS', 'TEAM', 'for its group', 'note', at);
  })();
  store.close();
  return path;
}

test('a seat reads its own mail, the mail for everyone and for its group; not what it sent, already saw or came before it joined', () => {
  const read = readSeatMailMessagesForSeat('HAND-90', 0, { msgPath: ledger() });
  expect(read.messages.map((m) => (m as { body?: string }).body)).toEqual(['for the seat', 'for everyone', 'for its group']);
});

test('the read finds the seat by index: it never walks the mail or the receipts of the other seats', () => {
  const path = ledger();
  const query = Database.prototype.query;
  const seen: { db: Database; sql: string }[] = [];
  const spy = spyOn(Database.prototype, 'query').mockImplementation(function (this: Database, sql: string) {
    seen.push({ db: this, sql });
    return query.call(this, sql) as never;
  });
  try { readSeatMailMessagesForSeat('HAND-90', 0, { msgPath: path }); } finally { spy.mockRestore(); }
  const db = new Database(path);
  const plan = (needle: string): string => {
    const sql = [...new Set(seen.map((s) => s.sql))].find((one) => one.includes(needle));
    expect(sql).toBeDefined();
    return (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql!.split('?').length - 1).fill(0)) as { detail: string }[]).map((r) => r.detail).join('\n');
  };
  const receipts = plan('SELECT DISTINCT message_id FROM msg_receipts');
  const mail = plan('SELECT m.id, m.sender, m.recipient, m.body');
  db.close();
  expect(receipts).toContain('idx_msg_receipts_recipient (recipient=? AND message_id>?)');
  expect(mail).toContain('idx_msg_messages_recipient_id (recipient=? AND id>?)');
  expect(mail).not.toContain('INTEGER PRIMARY KEY (rowid>?)');
});
