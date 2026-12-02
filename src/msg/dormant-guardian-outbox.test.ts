import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { enqueueDormantGuardian, escalateDormantOnce, installDormantGuardianOutbox, listDormantGuardianWork, markDormantDispatched, recordDormantReply } from './dormant-guardian-outbox.js';

function fixture() {
  const db = new Database(':memory:');
  installDormantGuardianOutbox(db);
  db.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
  return db;
}

describe('dormant outbox persistence primitives', () => {
  test('enqueue shares caller transaction; duplicate identity is stable and conflict rejected', () => {
    const db = fixture();
    expect(() => db.transaction(() => {
      db.query("INSERT INTO messages VALUES (1, 'request')").run();
      enqueueDormantGuardian(db, 1, 'RES', 1000);
      throw new Error('rollback');
    }).immediate()).toThrow();
    expect(db.query('SELECT * FROM dormant_guardian_outbox').all()).toHaveLength(0);
    expect(db.query('SELECT * FROM messages').all()).toHaveLength(0);
    enqueueDormantGuardian(db, 1, 'RES', 1000);
    enqueueDormantGuardian(db, 1, 'RES', 1000);
    expect(db.query('SELECT * FROM dormant_guardian_outbox').all()).toHaveLength(1);
    expect(() => enqueueDormantGuardian(db, 1, 'REL', 1000)).toThrow();
    db.close();
  });
  test('deadline escalation inserts one card, and insertion failure rolls back', () => {
    const db = fixture();
    enqueueDormantGuardian(db, 1, 'RES', 1000);
    const card = () => Number(db.query("INSERT INTO messages(body) VALUES ('OP card')").run().lastInsertRowid);
    expect(escalateDormantOnce(db, 1, 600999, card)).toBe(false);
    expect(() => escalateDormantOnce(db, 1, 601000, () => { card(); throw new Error('failure'); })).toThrow();
    expect(db.query('SELECT * FROM messages').all()).toHaveLength(0);
    expect(escalateDormantOnce(db, 1, 601000, card)).toBe(true);
    expect(escalateDormantOnce(db, 1, 601001, card)).toBe(false);
    expect(db.query('SELECT * FROM messages').all()).toHaveLength(1);
    expect(recordDormantReply(db, 1)).toBe(false);
    db.close();
  });
  test('restart scan recovers pending and overdue work but excludes replies', () => {
    const db = fixture();
    enqueueDormantGuardian(db, 1, 'RES', 1000);
    enqueueDormantGuardian(db, 2, 'RES', 1000);
    enqueueDormantGuardian(db, 3, 'RES', 1000);
    markDormantDispatched(db, 2);
    recordDormantReply(db, 3);
    expect(listDormantGuardianWork(db, 600999).map(w => [w.messageId, w.action])).toEqual([[1, 'dispatch']]);
    expect(listDormantGuardianWork(db, 601000).map(w => [w.messageId, w.action])).toEqual([[1, 'escalate'], [2, 'escalate']]);
    expect(() => listDormantGuardianWork(db, NaN)).toThrow();
    db.close();
  });
  test('reply wins before escalation; failed dispatch remains pending', () => {
    const db = fixture();
    enqueueDormantGuardian(db, 1, 'RES', 1000);
    expect(recordDormantReply(db, 1)).toBe(true);
    expect(escalateDormantOnce(db, 1, 601000, () => 1)).toBe(false);
    expect(markDormantDispatched(db, 1)).toBe(false);
    enqueueDormantGuardian(db, 2, 'RES', 1000);
    expect(markDormantDispatched(db, 2)).toBe(true);
    expect(markDormantDispatched(db, 2)).toBe(false);
    db.close();
  });
});
