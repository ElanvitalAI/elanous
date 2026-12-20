import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { pendingOwnMail } from '../../../loop-agent/own-inbox.js';
import { sayToLoopAgent } from '../../../loop-agent/v3/loop-tab-talk.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as ticks } from './GOAL-LAND-REPAIR-45718-PROOF.js';

// In-process only. No spawn, setsid, double-fork, inherited descriptors or reaper rows.
// SQLite busy waits use MsgStore's timeout. No platform-specific process behavior on Windows.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-45718-PROOF',
  title: 'A failed commit cannot detach a talk prescription from its mail',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'commit');
    const now = new Date();
    const store = new MsgStore(join(stateRoot, 'mail.db'), { now: () => now, addressBook: null, readers: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
    const ledger = rxPath(stateRoot, 'default', { elan: 'guardian' }, loadElanLedgerPolicy());
    const send = (text: string) => sayToLoopAgent({ store, stateRoot, agentId: 'guardian', address: 'GUARDIAN', speaker: 'CROWN', now, text });
    try {
      // Deferred foreign keys fail at COMMIT, after every statement has succeeded.
      store.db.exec(`PRAGMA foreign_keys=ON;
        CREATE TABLE parent(id INTEGER PRIMARY KEY);
        CREATE TABLE fault(id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER fail_post AFTER INSERT ON msg_messages BEGIN INSERT INTO fault VALUES (1); END;`);
      assert.match(send('자원 현황').line, /FOREIGN KEY/i);
      assert.equal(store.getMessage(1), null);
      assert.deepEqual(readRx(ledger), []);
      store.db.exec(`DROP TRIGGER fail_post;
        CREATE TRIGGER fail_publish AFTER UPDATE OF refs_json ON msg_messages BEGIN INSERT INTO fault VALUES (1); END;`);
      const text = '자원 현황 알려줘';
      assert.equal(send(text).ok, false);
      assert.equal(store.getMessage(1)?.body, text);
      assert.deepEqual(pendingOwnMail(store, 'GUARDIAN', now.getTime()), []);
      assert.deepEqual(readRx(ledger).map(r => [r.id, r.symptom]), [['talk-1', text]]);
      store.db.exec('DROP TRIGGER fail_publish');
      const retry = send(text);
      assert.ok(retry.ok && retry.msgId === 1);
      assert.deepEqual(pendingOwnMail(store, 'GUARDIAN', now.getTime()).map(m => m.id), [1]);
      assert.equal(readFileSync(ledger, 'utf8').trim().split('\n').length, 1);
      assert.deepEqual(readRx(ledger).map(r => r.verify), ['probe:door-ran:resource.status#mail1']);
      ctx.recorder.event('commit.recovered', { mail: retry.msgId });
    } catch (error) {
      return { ok: false, reason: 'commit recovery', diff: String(error) };
    } finally { store.close(); }
    return ticks[0]!.run(ctx);
  },
}];
