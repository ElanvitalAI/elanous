import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import type { EventRuleHands } from '../../../event-rules/run.js';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Made up: the phone and the hands. The way in, the owner's list, the store and the graph are the real ones. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVENT-RULE-PLACE-NAME-ONLY',
  title: 'The phone says «arrived» or «left» with the name of a place, and where that place is never comes in',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'place-rules'), dir = join(root, 'event-rules'), lines: string[] = [], told: string[] = [];
    // A computer whose rules were made before there were places keeps them.
    mkdirSync(dir, { recursive: true });
    const old = new Database(join(dir, 'event-rules.sqlite'), { create: true });
    old.exec(`CREATE TABLE rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, trigger TEXT NOT NULL, proof TEXT NOT NULL, fields TEXT NOT NULL, action TEXT NOT NULL, sentence TEXT NOT NULL, question TEXT NOT NULL,
      late INTEGER NOT NULL, lang TEXT NOT NULL, key_hash TEXT NOT NULL, is_on INTEGER NOT NULL DEFAULT 0, tried INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, refused INTEGER NOT NULL DEFAULT 0);
      INSERT INTO rules (id, name, trigger, proof, fields, action, sentence, question, late, lang, key_hash, created) VALUES ('old1', '옛 규칙', 'phone', 'key', '[]', 'notify', '', '', 60, 'ko', '${'0'.repeat(64)}', 1)`);
    old.close();
    const unhook = debug.registerSink({ emit: (record: unknown) => { lines.push(JSON.stringify(record)); } } as unknown as Parameters<typeof debug.registerSink>[0]);
    const hands: EventRuleHands = { notify: (rule, event) => { told.push(`${rule.name} ${Object.values(event.fields).join()}`); }, keep: () => undefined, work: async () => 'w', asks: () => undefined, answered: () => undefined };
    let ahead = 0;
    const api = createEventRulesApi({ dir, root, hands, now: () => Date.now() + ahead });
    const mine = async (body?: unknown) => (await api.owner(new Request('http://127.0.0.1/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json() as Promise<any>;
    const says = async (key: string, body: unknown) => { const answer = await api.eventIn(new Request('http://127.0.0.1/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': key }, body: body === null ? '' : JSON.stringify(body) }), true); return [answer.status, (await answer.json() as { result: string }).result]; };
    const until = async (n: number) => { const end = Date.now() + 20_000; while (told.length < n) { if (Date.now() > end) throw new Error(`told ${told.length} of ${n}`); await Bun.sleep(20); } };
    try {
      const rule = (more: object) => ({ do: 'add', rule: { name: '출근', trigger: 'place', action: 'notify', place: '사무실', way: 'arrived', ...more } });
      assert.equal((await mine()).rules[0].id, 'old1');
      for (const wrong of [{ place: '' }, { place: '12.34567, 76.54321' }, { place: '12,34567' }, { way: 'near' }]) assert.equal((await mine(rule(wrong))).error, 'place', JSON.stringify(wrong));
      const came = await mine(rule({ fields: ['latitude', 'longitude'] })), left = await mine(rule({ name: '퇴근', way: 'left' }));
      assert.deepEqual(came.rule.fields, [], 'a place rule can name nothing else to be taken');
      for (const one of [came, left]) { await mine({ do: 'try', id: one.rule.id }); await mine({ do: 'on', id: one.rule.id }); }

      // The phone sends more than the name. Only the name of the rule is written down.
      assert.deepEqual(await says(came.key, { place: '사무실', way: 'arrived', latitude: 12.34567, longitude: 76.54321, id: '12.34567/76.54321', address: '지어낸 길 1' }), [202, 'taken']);
      await until(1); assert.deepEqual(told, ['출근 사무실']);
      assert.deepEqual((await mine()).records[0].fields, { 도착: '사무실' });
      assert.deepEqual(await says(came.key, { latitude: 12.99999 }), [200, 'again'], 'the same arrival, whatever else it says');
      // Another place, or the other way, is not this rule.
      assert.deepEqual([await says(came.key, { place: '집' }), await says(came.key, { place: '사무실', way: 'left' }), await says(came.key, { place: '집 12.34567,76.54321' })], [[200, 'other'], [200, 'other'], [200, 'other']]);
      assert.deepEqual(await says(left.key, null), [202, 'taken'], 'the address alone says it too'); await until(2);

      // The signed-in phone needs no address: it names the place, and what is on for it starts.
      ahead += 61_000;
      assert.deepEqual(await mine({ do: 'went', place: '사무실', way: 'arrived', latitude: 12.34567 }), { started: 1 }); await until(3);
      assert.deepEqual([await mine({ do: 'went', place: '집', way: 'arrived' }), await mine({ do: 'went', place: '사무실' }), await mine({ do: 'went' })], [{ started: 0 }, { started: 0 }, { started: 0 }]);
      await mine({ do: 'off', id: left.rule.id }); assert.deepEqual(await mine({ do: 'went', place: '사무실', way: 'left' }), { started: 0 });
      assert.deepEqual(told, ['출근 사무실', '퇴근 사무실', '출근 사무실']); assert.equal((await mine()).records.length, 3);

      const files = (at: string): string[] => readdirSync(at).flatMap((name) => { const file = join(at, name); return statSync(file).isDirectory() ? files(file) : [file]; });
      const written = [...files(root).map((file) => [file, readFileSync(file, 'latin1')] as const), ['the log', lines.join('\n')] as const];
      assert.ok(lines.some((one) => one.includes('event-rules')) && written.length > 3);
      for (const [where, text] of written) for (const number of ['12.34567', '76.54321', '12.99999']) assert.ok(!text.includes(number), `where the phone was stands in ${where}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); } finally { api.stop(); unhook(); }
  },
}];
