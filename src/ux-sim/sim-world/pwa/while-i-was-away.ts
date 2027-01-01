// Route evidence: a computer look, a night of events, and acknowledgement.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { NoticeLedger } from '../../../notices/notice-ledger.js';
import { NoticeDoor, _setNoticeDoorForTest } from '../../../notices/notice-door.js';
import { handleNotices } from '../../../notices/notices-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
/* The screen journey still needs a shipped-entry browser scene. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHILE-I-WAS-AWAY', title: 'An away account after a computer view',
  async run(ctx) {
    const ledger = new NoticeLedger(join(ctx.universeRoot, `away-${ctx.seed}-${ctx.engine}.db`));
    let now = 1_000_000;
    const door = new NoticeDoor(ledger, { now: () => now, subscriptions: () => [] });
    _setNoticeDoorForTest(door);
    const auth = { bearerToken: 'test-owner' };
    const headers = { authorization: 'Bearer test-owner' };
    const get = () => handleNotices(new Request('https://example.test/v1/notices/away', { headers }), auth);
    const event = (key: string, kind: string) => door.happened({ key, kind, name: key, place: 'chat', url: '/app/chat' });
    try {
      assert.equal((await get()).status, 200);
      assert.equal((await (await get()).json()).since, null);
      event('before', 'task_done');
      now += 1000;
      const beat = await handleNotices(new Request('https://example.test/v1/notices/here', { method: 'POST', headers, body: JSON.stringify({ page: 'desktop', device: 'desktop', kind: 'computer', front: true, idleMs: 0, places: [], can: true }) }), auth);
      assert.equal(beat.status, 200);
      now += 3 * 60 * 60 * 1000;
      for (const id of ['one', 'two', 'three', 'four']) event(id, 'task_done');
      event('failure', 'task_failed'); event('wait-one', 'decision'); event('wait-two', 'task_waiting');
      const response = await get();
      assert.equal(response.status, 200);
      const result = await response.json() as { through: number; since: number; failed: {name: string}[]; completed: {name: string}[]; waiting: {name: string}[] };
      assert.equal(result.since, 1_001_000);
      assert.deepEqual(result.failed.map(row => row.name), ['failure']);
      assert.deepEqual(result.completed.map(row => row.name).sort(), ['four', 'one', 'three', 'two']);
      assert.deepEqual(result.waiting.map(row => row.name).sort(), ['wait-one', 'wait-two']);
      assert.equal((await handleNotices(new Request('https://example.test/v1/notices/away'), auth)).status, 401);
      const seen = await handleNotices(new Request('https://example.test/v1/notices/away', { method: 'POST', headers, body: JSON.stringify({ through: (result as { through: number }).through }) }), auth);
      assert.equal(seen.status, 200, 'expected acknowledgement to succeed');
      assert.deepEqual((await (await get()).json()).failed, [], 'expected no account after acknowledgement');
      ctx.recorder.event('away-api-partial', { failed: 1, completed: 4, waiting: 2 });
      return { ok: true };
    } catch (error) { return simWorldFailure(`Away API partial contract: ${String(error)}`); }
    finally { _setNoticeDoorForTest(undefined); ledger.close(); }
  },
}];
