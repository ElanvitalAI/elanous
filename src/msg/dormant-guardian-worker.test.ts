import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enqueueDormantGuardian, installDormantGuardianOutbox, recordDormantReply } from './dormant-guardian-outbox.js';
import { runDormantGuardianScan } from './dormant-guardian-worker.js';

describe('injected dormant guardian scan', () => {
  test('a reply while an earlier dispatch waits suppresses later stale work', async () => {
    const db = new Database(':memory:');
    try {
      installDormantGuardianOutbox(db);
      enqueueDormantGuardian(db, 1, 'RES', 1000);
      enqueueDormantGuardian(db, 2, 'RES', 1000);
      const sent: number[] = [];
      const errors = await runDormantGuardianScan(db, 1000, {
        dispatch: async work => {
          sent.push(work.messageId);
          if (work.messageId === 1) expect(recordDormantReply(db, 2)).toBe(true);
        },
        insertCard: () => { throw new Error('unexpected card'); },
      });
      expect(errors).toEqual([]);
      expect(sent).toEqual([1]);
    } finally { db.close(); }
  });
  test('disk restart recovers obligations and two connections serialize reply versus card', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dormant-test-'));
    const path = join(dir, 'ledger.sqlite');
    let a = new Database(path);
    try {
      installDormantGuardianOutbox(a);
      a.exec('CREATE TABLE cards(id INTEGER PRIMARY KEY, message_id INTEGER UNIQUE)');
      enqueueDormantGuardian(a, 1, 'RES', 1000);
      enqueueDormantGuardian(a, 2, 'RES', 1000);
      a.close();
      a = new Database(path);
      const b = new Database(path);
      try {
        const effects = {
          dispatch: async () => { throw new Error('should not dispatch at deadline'); },
          insertCard: (work: { messageId: number }) => Number(a.query('INSERT INTO cards(message_id) VALUES (?)').run(work.messageId).lastInsertRowid),
        };
        b.transaction(() => { expect(recordDormantReply(b, 1)).toBe(true); }).immediate();
        expect(await runDormantGuardianScan(a, 601000, effects)).toEqual([]);
        b.transaction(() => { expect(recordDormantReply(b, 2)).toBe(false); }).immediate();
        expect(a.query('SELECT message_id FROM cards').all()).toEqual([{ message_id: 2 }]);
      } finally { b.close(); }
    } finally { a.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  test('retries failed dispatch and duplicate scans; suppresses replied and inserts one card', async () => {
    const db = new Database(':memory:');
    installDormantGuardianOutbox(db);
    db.exec('CREATE TABLE cards(id INTEGER PRIMARY KEY, message_id INTEGER UNIQUE)');
    enqueueDormantGuardian(db, 1, 'RES', 1000);
    enqueueDormantGuardian(db, 2, 'RES', 1000);
    const runs = new Set<string>();
    let fail = true;
    const effects = {
      dispatch: async (work: { runId: string }) => { if (fail) throw new Error('fake offline'); runs.add(work.runId); },
      insertCard: (work: { messageId: number }) => Number(db.query('INSERT INTO cards(message_id) VALUES (?)').run(work.messageId).lastInsertRowid),
    };
    expect(await runDormantGuardianScan(db, 1000, effects)).toHaveLength(2);
    fail = false;
    expect(await runDormantGuardianScan(db, 1001, effects)).toEqual([]);
    expect(await runDormantGuardianScan(db, 1002, effects)).toEqual([]);
    expect([...runs]).toEqual(['dormant-guardian:1', 'dormant-guardian:2']);
    expect(recordDormantReply(db, 1)).toBe(true);
    expect(await runDormantGuardianScan(db, 601000, effects)).toEqual([]);
    expect(await runDormantGuardianScan(db, 601001, effects)).toEqual([]);
    expect(db.query('SELECT message_id FROM cards').all()).toEqual([{ message_id: 2 }]);
    db.close();
  });
});
