import { describe, expect, test } from 'bun:test';
import { MsgStore } from './msg-store.js';
import { installDormantGuardianOutbox } from './dormant-guardian-outbox.js';
import { shouldRouteToDormantGuardian } from './dormant-guardian-policy.js';
import { runDormantGuardianScan } from './dormant-guardian-worker.js';

describe('dormant guardian ledger transaction', () => {
  test('synthetic dormant requests route once and only the unanswered request escalates at ten minutes', async () => {
    const store = new MsgStore(':memory:');
    try {
      const dormant = { from: 'TC', to: 'RES', body: 'synthetic request', intent: 'request' as const };
      expect(shouldRouteToDormantGuardian(dormant, { isLive: () => false })).toBe(true);
      expect(shouldRouteToDormantGuardian(dormant, { isLive: () => true })).toBe(false);
      const answered = store.postDormantGuardian(dormant, { dedupe: true });
      expect(store.postDormantGuardian(dormant, { dedupe: true }).id).toBe(answered.id);
      const unanswered = store.postDormantGuardian({ ...dormant, body: 'unanswered' });
      store.db.exec('CREATE TABLE synthetic_cards(id INTEGER PRIMARY KEY, message_id INTEGER UNIQUE)');
      const runs = new Set<string>();
      const effects = {
        dispatch: async (work: { runId: string }) => { runs.add(work.runId); },
        insertCard: (work: { messageId: number }) => Number(store.db.query('INSERT INTO synthetic_cards(message_id) VALUES (?)').run(work.messageId).lastInsertRowid),
      };
      const started = Math.max(Date.parse(answered.createdAt), Date.parse(unanswered.createdAt));
      expect(await runDormantGuardianScan(store.db, started, effects)).toEqual([]);
      expect(await runDormantGuardianScan(store.db, started + 1, effects)).toEqual([]);
      expect(runs).toEqual(new Set([`dormant-guardian:${answered.id}`, `dormant-guardian:${unanswered.id}`]));
      store.post({ from: 'RES', to: 'TC', body: 'synthetic reply', kind: 'reply', replyTo: answered.id });
      const deadline = Date.parse(unanswered.createdAt) + 600_000;
      expect(await runDormantGuardianScan(store.db, deadline - 1, effects)).toEqual([]);
      expect(store.db.query('SELECT message_id FROM synthetic_cards').all()).toEqual([]);
      expect(await runDormantGuardianScan(store.db, deadline, effects)).toEqual([]);
      expect(await runDormantGuardianScan(store.db, deadline, effects)).toEqual([]);
      expect(store.db.query('SELECT message_id FROM synthetic_cards').all()).toEqual([{ message_id: unanswered.id }]);
    } finally { store.close(); }
  });
  test('only direct reply from the original addressee closes its pending obligation atomically', () => {
    const store = new MsgStore(':memory:');
    try {
      const request = store.postDormantGuardian({ from: 'TC', to: 'RES', body: 'Please decide', intent: 'request' });
      store.post({ from: 'JUD', to: 'TC', body: 'not the recipient', kind: 'reply', replyTo: request.id });
      expect(store.db.query('SELECT state FROM dormant_guardian_outbox WHERE message_id = ?').get(request.id)).toEqual({ state: 'pending' });
      store.db.exec("CREATE TRIGGER reject_reply BEFORE UPDATE OF state ON dormant_guardian_outbox BEGIN SELECT RAISE(ABORT, 'failed transition'); END");
      expect(() => store.post({ from: 'RES', to: 'TC', body: 'answer', kind: 'reply', replyTo: request.id })).toThrow();
      expect(store.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE body = 'answer'").get()).toEqual({ n: 0 });
      store.db.exec('DROP TRIGGER reject_reply');
      store.post({ from: 'RES', to: 'TC', body: 'answer', kind: 'reply', replyTo: request.id });
      expect(store.db.query('SELECT state FROM dormant_guardian_outbox WHERE message_id = ?').get(request.id)).toEqual({ state: 'replied' });
    } finally { store.close(); }
  });
  test('stores request and one recoverable obligation on deduplicated retry', () => {
    const store = new MsgStore(':memory:');
    const request = { from: 'TC', to: 'RES', body: 'Please decide', intent: 'request' as const };
    const first = store.postDormantGuardian(request, { dedupe: true });
    const retry = store.postDormantGuardian(request, { dedupe: true });
    expect(retry.id).toBe(first.id);
    expect(store.db.query('SELECT message_id, original_recipient, run_id, deadline_ms FROM dormant_guardian_outbox').all()).toEqual([{
      message_id: first.id, original_recipient: 'RES', run_id: `dormant-guardian:${first.id}`,
      deadline_ms: Date.parse(first.createdAt) + 600_000,
    }]);
    store.close();
  });
  test('outbox failure rolls back request', () => {
    const store = new MsgStore(':memory:');
    installDormantGuardianOutbox(store.db);
    store.db.exec("CREATE TRIGGER reject_guardian BEFORE INSERT ON dormant_guardian_outbox BEGIN SELECT RAISE(ABORT, 'outbox failed'); END");
    expect(() => store.postDormantGuardian({ from: 'TC', to: 'RES', body: 'Please decide', intent: 'request' })).toThrow();
    expect(store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get()).toEqual({ n: 0 });
    store.close();
  });
});
