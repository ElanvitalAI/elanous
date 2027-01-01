import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { checkMore, readMore } from '../../../event-rules/more/late.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const json = async (response: Response): Promise<any> => await response.json();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-MORE-SETTINGS-ONE-PLACE',
  title: 'An event rule keeps one place for its extra settings and refuses unknown ones',
  async run(ctx) {
    // Outside world: a database written by an earlier version, before the more column existed.
    const dir = join(ctx.universeRoot, 'event-rules');
    mkdirSync(dir, { recursive: true });
    const old = new Database(join(dir, 'event-rules.sqlite'));
    old.exec(`CREATE TABLE rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, trigger TEXT NOT NULL, proof TEXT NOT NULL, fields TEXT NOT NULL, action TEXT NOT NULL, sentence TEXT NOT NULL, question TEXT NOT NULL, late INTEGER NOT NULL, lang TEXT NOT NULL, key_hash TEXT NOT NULL, is_on INTEGER NOT NULL DEFAULT 0, tried INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, refused INTEGER NOT NULL DEFAULT 0);
      INSERT INTO rules VALUES ('old', 'Old', 'server', 'key', '[]', 'notify', '', '', 9, 'en', '${'0'.repeat(64)}', 0, 0, 1, 0);`);
    old.close();
    let notices = 0;
    const now = Date.now();
    const api = createEventRulesApi({
      dir,
      now: () => now,
      root: ctx.universeRoot,
      hands: {
        notify() { notices++; },
        keep() {},
        async work() { return 'work'; },
        asks() {},
        answered() {},
      },
      phones: () => 0,
    });
    const post = (body: unknown) => api.owner(new Request('http://127.0.0.1/v1/event-rules', { method: 'POST', body: JSON.stringify(body) }));
    try {
      assert.deepEqual(checkMore({ late: 10 }, 60), { late: 10 }, 'the original entry point validates settings');
      assert.throws(() => checkMore({ surprise: true }, 60), /more/, 'the original entry point refuses unknown settings');
      assert.deepEqual(readMore('{"late":10,"future":true}'), { late: 10 }, 'the original entry point reads known future settings');
      const initial = await json(await api.owner(new Request('http://127.0.0.1/v1/event-rules')));
      const oldRule = initial.rules.find((one: { id: string }) => one.id === 'old');
      assert.equal(oldRule.lateMinutes, 9, 'old lateness must remain 9');
      assert.deepEqual(oldRule.more, {}, 'old rules must open with empty more');
      const made = await post({ do: 'add', rule: { name: '늦은 작업', trigger: 'server', action: 'notify', fields: ['order_number'], more: { late: 7 } } });
      assert.equal(made.status, 200);
      const rule = (await json(made)).rule;
      assert.equal(rule.more.late, 7);
      assert.equal(rule.lateMinutes, 7);

      const listed = await api.owner(new Request('http://127.0.0.1/v1/event-rules'));
      assert.equal(listed.status, 200);
      const row = (await json(listed)).rules.find((one: { id: string }) => one.id === rule.id);
      assert.equal(row.more.late, 7);

      const unknown = await post({ do: 'add', rule: { name: '알 수 없는 설정', trigger: 'server', action: 'notify', more: { late: 7, surprise: true } } });
      assert.equal(unknown.status, 400);
      assert.deepEqual(await json(unknown), { error: 'more' });

      const changed = await post({ do: 'more', id: rule.id, more: { late: 10 } });
      assert.equal(changed.status, 200, 'changing lateness should succeed');
      assert.equal((await json(changed)).rule.more.late, 10, 'lateness should be 10');
      const badChange = await post({ do: 'more', id: rule.id, more: { unknown: 1 } });
      assert.equal(badChange.status, 400, 'unknown settings must be refused');
      await post({ do: 'try', id: rule.id });
      await post({ do: 'on', id: rule.id });
      const key = (await json(await post({ do: 'new-address', id: rule.id }))).key;
      const delivered = await api.eventIn(new Request('http://127.0.0.1/event', { method: 'POST', headers: { 'x-event-key': key }, body: JSON.stringify({ at: new Date(now - 11 * 60_000).toISOString() }) }), true);
      assert.equal(delivered.status, 202, 'the old event should be accepted');
      let state: string | undefined;
      for (let attempt = 0; attempt < 100; attempt++) {
        const listed = await json(await api.owner(new Request('http://127.0.0.1/v1/event-rules')));
        state = listed.records[0]?.state;
        if (state === 'late') break;
        await new Promise(resolve => setTimeout(resolve, 10)); // wait-reason: allow the asynchronous event pump to finish
      }
      assert.equal(state, 'late', `expected event to be late; saw ${state}`);
      assert.equal(notices, 0, 'an 11-minute-old event must not notify');
      // The disk is the outside world: a future version may have written a name we do not know.
      const db = new Database(join(dir, 'event-rules.sqlite'));
      db.query('UPDATE rules SET more = ? WHERE id = ?').run(JSON.stringify({ late: 10, future: true }), rule.id);
      db.close();
      const future = await json(await api.owner(new Request('http://127.0.0.1/v1/event-rules')));
      assert.deepEqual(future.rules.find((one: { id: string }) => one.id === rule.id).more, { late: 10 }, 'known settings survive unknown names on read');

      const legacy = await post({ do: 'add', rule: { name: '이전 늦춤', trigger: 'server', action: 'notify', lateMinutes: 9 } });
      assert.equal(legacy.status, 200);
      const legacyRule = (await json(legacy)).rule;
      assert.equal(legacyRule.lateMinutes, 9);
      assert.deepEqual(legacyRule.more, {});
      return { ok: true } as const;
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      api.stop();
    }
  },
}];
