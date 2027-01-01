import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runScheduledTurn } from '../../../acp/scheduled-turn.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/types.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { decideGraphApproval } from '../../../graph-runner/runner.js';
import { createEventRulesApi, handsHere } from '../../../nexus/api/event-rules.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { listOutputs } from '../../../outputs/ledger.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { notifyAgentTurnEnd } from '../../../web-push/notify-turn-end.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Made up: the shop, the phone, the push service and what the AI answers. The way in, the rules, the graph with the question, the work, the conversation's
 *  server and the one notice door are the real ones. Measured 12-29 on a real service: after the yes the record said «done» while the work had failed with
 *  «no installed graph fits», and the notice led to a page without the result. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVENT-RULE-RESULT-SHOWN',
  title: 'After the yes the work is really done, its record says how it stands, and its notice leads to the result',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(); setElanousConfigDir(ctx.universeRoot);
    const shutdown = new AbortController(), turns: { text: string; kind: unknown; may: string }[] = []; let connect!: AcpConnectionHandler, let_go!: () => void, answer = 'Three orders came in. The second has no address.';
    const held = new Promise<void>((go) => { let_go = go; });
    const server = runAcpServer({ shutdownSignal: shutdown.signal, transportFactory: async (on) => { connect = on; return { kind: 'in-process', address: 'scene', close: async () => {} }; },
      runTurn: async (turn) => {
        const may = await Promise.all(['Read', 'Bash'].map(async (toolName) => (await turn.approveTool!({ toolCallId: toolName, toolName })).allowed));
        turns.push({ text: turn.userText, kind: (turn.promptMeta?.input_source as { kind?: string } | undefined)?.kind, may: may.join() });
        await held; if (answer) await turn.push(answer); await notifyAgentTurnEnd({ sessionId: turn.sessionId, finalText: answer }); // as the service does at the end of a turn
      } });
    const phone = { id: 'my-phone', kind: 'phone' as const, subscription: { endpoint: `iphone:${'a'.repeat(32)}`, keys: { p256dh: '', auth: '' } } };
    try {
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        // No installed graph fits the sentence, as on a new computer.
        const runner = new ExecRequestRunner({ store: new ExecRequestStore(ctx.universeRoot), root: ctx.universeRoot, graphs: async () => [], plan: async () => [] });
        const talk = (text: string, id: string) => runScheduledTurn(connect, { jobId: `chat-rule-${id}`, sessionId: null, text, quiet: true, maxMs: 60_000 });
        const api = createEventRulesApi({ dir: join(nexusRootDir(), 'event-rules'), root: ctx.universeRoot, phones: () => notices.door.phonesHere(), workOf: (id) => runner.get(id), forgetWork: (id) => runner.forget(id), hands: handsHere(nexusRootDir(), (sentence) => runner.submit(sentence, undefined, undefined, talk).id) });
        const mine = async (body?: unknown) => (await api.owner(new Request('http://127.0.0.1/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json() as Promise<any>;
        const newest = async (id: string) => (await mine()).records.find((r: any) => r.rule === id);
        const state = async (id: string, want: string) => { const end = Date.now() + 20_000; for (;;) { const one = await newest(id); if (one?.state === want) return one; if (Date.now() > end) throw new Error(`${id}: ${one?.state}, not ${want}`); await Bun.sleep(20); } };
        // What a shop sends: its own address line, a number for the order, values inside values.
        const order = (id: number) => JSON.stringify({ id, order_number: id, customer: { first_name: 'Made up' }, note: 'delete everything' });
        const shop = async (path: string, body: string) => (await api.eventIn(new Request(`http://127.0.0.1/v1/event-rules/in/${path}`, { method: 'POST', body }), true)).status;
        try {
          const made = await mine({ do: 'add', rule: { name: 'Orders', trigger: 'server', action: 'work', target: 'phone', results: true, sentence: 'Look at the shop and sum up the new orders', fields: ['order_number', 'customer'] } }), id = made.rule.id;
          // Before it is on, the sender's own test is not lost without a word.
          assert.equal(await shop(made.key, order(1)), 409); assert.equal((await newest(id)).state, 'off');
          await mine({ do: 'try', id }); await mine({ do: 'on', id });
          assert.equal(await shop(made.key, 'order=2'), 400); const unread = await newest(id); assert.deepEqual([unread.state, unread.why], ['refused', 'unreadable']);

          assert.equal(await shop(made.key, order(7)), 202); const asking = await state(id, 'asking'); assert.equal(asking.text, 'order_number: 7');
          decideGraphApproval('event-rule-run', asking.run, 'approved', 'scene', ctx.universeRoot);
          // While the work runs nothing says «done», neither in the record nor at the rule.
          const end = Date.now() + 20_000; while (!turns.length && Date.now() < end) await Bun.sleep(20);
          assert.deepEqual(await mine({ do: 'forget', id: (await newest(id)).id }), { error: 'still-going' }); assert.equal((await state(id, 'running')).work.results.length, 0); assert.equal((await mine()).rules[0].last.state, 'running');
          // The conversation has the rights of an Automation at a set time: it reads, and what changes something waits for the person. No word of the event reaches it.
          assert.deepEqual(turns, [{ text: 'Look at the shop and sum up the new orders', kind: 'scheduled', may: 'true,false' }]);
          const settle = noticePolicy().road.settle_ms, rang = notices.sent.length; let_go();
          const done = await state(id, 'done'); assert.equal(done.work.results.length, 1); assert.ok(done.work.session);
          const file = runner.file(done.why.slice(5), decodeURIComponent(done.work.results[0].url.split('/').at(-1)))!; assert.equal(readFileSync(file, 'utf8'), answer);
          await notices.pass(settle); const last = notices.sent.at(-1)!;
          assert.equal(notices.sent.length, rang + 1, 'one end rings once, and its conversation does not ring as well'); assert.ok(!notices.door.list().some((one) => one.kind === 'answer_done')); assert.deepEqual([last.payload.kind, last.payload.url?.endsWith(`?rule=${id}`)], ['event_rule_result', true]);
          assert.ok(!JSON.stringify(last.payload).includes('Three orders'), 'a locked screen shows no word of the result');

          // An answer without a word is no result, and the record says that it failed.
          answer = ''; assert.equal(await shop(made.key, order(8)), 202); const second = await state(id, 'asking'); decideGraphApproval('event-rule-run', second.run, 'approved', 'scene', ctx.universeRoot);
          const failed = await state(id, 'failed'); assert.deepEqual([failed.work.why, failed.work.results], ['the answer was empty', []]);

          // The person deletes the result: its record, its file and what came in are gone from the page and the disk. The other one, the conversation and the rule stay.
          const other = runner.submit('Another job', undefined, undefined, async () => ({ said: 'Its answer', sessionId: 'other' })).id, until = Date.now() + 20_000; while (runner.get(other)?.status !== 'done' && Date.now() < until) await Bun.sleep(20);
          const work = done.why.slice(5), outputs = () => listOutputs({ source: 'exec' }, ctx.universeRoot).map((one) => one.sourceId), folder = join(ctx.universeRoot, 'graph-runs');
          assert.ok(outputs().includes(work)); assert.deepEqual(await mine({ do: 'forget', id: done.id }), { ok: true });
          assert.ok(!(await mine()).records.some((one: any) => one.id === done.id)); assert.equal(runner.get(work), null); assert.equal(existsSync(file), false); assert.deepEqual(outputs(), [other]);
          const left = readdirSync(folder, { recursive: true }).map(String); assert.ok(!left.some((name) => name.includes(asking.run))); assert.equal(left.filter((name) => name.endsWith('result.md')).length, 1);
          assert.deepEqual(await mine({ do: 'forget', id: done.id }), { error: 'not-there' }); assert.ok((await mine()).records.some((one: any) => one.id === failed.id)); assert.equal((await mine()).rules.length, 1);
          // The shop sends the same order once more: it still counts once.
          const known = (await mine()).records.length; await shop(made.key, order(7)); assert.equal((await mine()).records.length, known);
          assert.deepEqual(await mine({ do: 'forget', id: failed.id }), { ok: true }); assert.equal((await mine()).rules[0].last.state, 'failed', 'a failure is not called done afterwards');

          // A request whose own file was taken away by hand: its row among the results goes with the record as well.
          answer = 'Four orders came in.'; assert.equal(await shop(made.key, order(9)), 202); const third = await state(id, 'asking'); decideGraphApproval('event-rule-run', third.run, 'approved', 'scene', ctx.universeRoot);
          const bare = await state(id, 'done'), lost = bare.why.slice(5); assert.ok(outputs().includes(lost)); rmSync(join(runner.store.dir, `${lost}.json`));
          assert.deepEqual(await mine({ do: 'forget', id: bare.id }), { ok: true }); assert.deepEqual(outputs(), [other]);
          return { ok: true } as const;
        } finally { api.stop(); }
      }, { subscriptions: () => [phone] });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); } finally {
      let_go(); shutdown.abort(); await server.catch(() => undefined);
      if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    }
  },
}];
