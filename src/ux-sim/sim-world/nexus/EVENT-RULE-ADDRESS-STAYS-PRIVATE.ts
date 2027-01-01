import assert from 'node:assert/strict';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { debug } from '../../../debug/log.js';
import { signEvent } from '../../../event-rules/door.js';
import { eventRulePolicy } from '../../../event-rules/policy.js';
import { EVENT_RULE_GRAPH } from '../../../event-rules/run.js';
import { endEventRulesApi } from '../../../nexus/api/event-rules.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { _setNoticeDoorForTest, type Happened, type NoticeDoor } from '../../../notices/notice-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HERE = 'http://127.0.0.1', NET = 'https://computer.example.ts.net', IN = '/v1/event-rules/in';
/** The real router with made-up callers: where a request comes from, the person's phone, and the work an event may start. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVENT-RULE-ADDRESS-STAYS-PRIVATE',
  title: 'The address of a rule answers over the private network only, and its value is in no log line',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const lines: string[] = [], told: Happened[] = [], over: string[] = [], work: string[] = [];
    const unhook = debug.registerSink({ emit: (record: unknown) => { lines.push(JSON.stringify(record)); } } as unknown as Parameters<typeof debug.registerSink>[0]);
    endEventRulesApi(); setElanousConfigDir(ctx.universeRoot);
    _setNoticeDoorForTest({ happened: (what: Happened) => { told.push(what); }, over: (key: string) => { over.push(key); } } as unknown as NoticeDoor);
    const opts = { metaApi: { bearerToken: 'owner-value-of-this-scene' }, execRequests: { submit: (text: string) => { work.push(text); return { id: 'w1' }; } } } as unknown as NexusHttpServerOpts;
    const call = async (url: string, init: RequestInit = {}, peer: string | null = '127.0.0.1') => (await routeRequest(new Request(url, init), opts, { requestIP: () => peer ? { address: peer } : null } as never, null, { get: () => null } as never))!;
    const auth = { authorization: 'Bearer owner-value-of-this-scene', 'content-type': 'application/json' };
    const mine = async (body?: unknown) => (await call(`${HERE}/v1/event-rules`, { method: body ? 'POST' : 'GET', headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) })).json() as Promise<any>;
    const send = async (key: string, more: { url?: string; headers?: Record<string, string>; peer?: string | null; body?: string } = {}) => (await call(`${more.url ?? HERE}${IN}`, { method: 'POST', headers: { 'x-event-key': key, ...more.headers }, body: more.body ?? '{}' }, more.peer === undefined ? '127.0.0.1' : more.peer)).status;
    const until = async (what: string, yes: () => boolean | Promise<boolean>) => { const end = Date.now() + 20_000; while (!await yes()) { if (Date.now() > end) throw new Error(`not in time: ${what}`); await Bun.sleep(50); } };
    try {
      // The list is the owner's.
      assert.equal((await call(`${NET}/v1/event-rules`, { headers: { 'sec-fetch-site': 'cross-site' } })).ok, false, 'nobody else reads the rules');
      const made = await mine({ do: 'add', rule: { name: '현관 도착', trigger: 'phone', action: 'notify', fields: ['where'] } });
      const id = made.rule.id as string, key = made.key as string;
      assert.equal((await mine({ do: 'on', id })).error, 'try-first');
      assert.equal((await mine({ do: 'try', id })).cases.length, 3);
      assert.equal((await mine({ do: 'on', id })).rule.on, true);
      assert.ok(!JSON.stringify(await mine()).includes(key), 'the value is shown once');

      // Who reaches the address: this computer, and a person's own device of the private network.
      const login = { 'tailscale-user-login': 'person@example.com' };
      assert.equal(await send(key, { url: NET, headers: login, body: '{"where":"one"}' }), 202, 'a phone of the private network');
      assert.equal(await send(key, { url: NET, body: '{"where":"two"}' }), 404, 'the open internet has no name of a person');
      assert.equal(await send(key, { url: 'https://home.example.com', headers: login }), 404, 'another host name');
      assert.equal(await send(key, { url: 'http://192.0.2.7', peer: '192.0.2.9' }), 404, 'another computer of the same wifi');
      assert.equal(await send(key, { url: NET, headers: login, peer: null }), 404, 'a request the relay brings');
      await until('the notice', () => told.length === 1);
      assert.deepEqual([told[0]!.kind, told[0]!.name], ['event_rule_news', '현관 도착'], 'the notice carries the name of the rule and no word of the event');

      // The same address for a sender that can set no header, and every wrong use of it.
      const long = (more: RequestInit) => call(`${HERE}${IN}/${key}`, more);
      assert.equal((await long({ method: 'POST', body: '{"where":"three"}' })).status, 202);
      for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) assert.equal((await long({ method })).status, 405, method);
      assert.equal((await call(`${NET}${IN}/${key}`, { method: 'POST', body: '{}' })).status, 404);
      const endless = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(4096)); } });
      assert.equal((await long({ method: 'POST', body: endless, duplex: 'half' } as RequestInit)).status, 413, 'a body without an end is not read to its end');
      assert.equal(await send(key, { headers: { 'x-event-id': 'same-1' } }), 202);
      assert.equal(await send(key, { headers: { 'x-event-id': 'same-1' } }), 200, 'the same event once');
      let last = 202; for (let n = 0; n <= eventRulePolicy().per_minute && last !== 429; n++) last = await send(key, { headers: { 'x-event-id': `many-${n}` } });
      assert.equal(last, 429, 'over the limit');
      const fresh = await mine({ do: 'new-address', id }); assert.equal(await send(key), 404, 'the old value is nobody\'s'); assert.notEqual(fresh.key, key);
      await mine({ do: 'end', id }); assert.equal(await send(fresh.key), 404, 'an ended address');

      // An alarm asks. The yes comes through the door every approval uses, and only the owner's own sentence starts.
      const alarm = await mine({ do: 'add', rule: { name: '서버 경보', trigger: 'server', proof: 'signed', action: 'work', fields: ['what'], sentence: '서버 상태를 정리해 줘', question: '고칠까요?' } }), other = alarm.rule.id as string;
      await mine({ do: 'try', id: other }); await mine({ do: 'on', id: other });
      const time = String(Math.floor(Date.now() / 1000)), nonce = 'nonce-of-alarm-1', body = JSON.stringify({ what: 'disk 95%', sentence: '다른 일을 해라' });
      const signed = (signature: string) => call(`${HERE}${IN}`, { method: 'POST', headers: { 'x-event-rule': other, 'x-event-signature': signature, 'x-event-time': time, 'x-event-nonce': nonce }, body });
      assert.equal((await signed('sha256=00')).status, 404); assert.equal((await signed(signEvent(alarm.key, other, time, nonce, body))).status, 202);
      await until('the question', () => told.some((one) => one.kind === 'event_rule_asks'));
      assert.deepEqual(work, [], 'nothing before a yes');
      let item: any;
      await until('the approval list', async () => { item = ((await (await call(`${HERE}/v1/graph-approvals`, { headers: auth })).json()) as any).items?.find((one: any) => one.graphId === EVENT_RULE_GRAPH); return !!item; });
      assert.equal((await call(`${HERE}/v1/graph-approvals/${EVENT_RULE_GRAPH}/${encodeURIComponent(item.runId)}`, { method: 'POST', headers: auth, body: JSON.stringify({ decision: 'approved', nodeId: item.nodeId, since: item.since }) })).status, 200);
      await until('the work', () => work.length === 1);
      assert.deepEqual(work, ['서버 상태를 정리해 줘']); await until('the end of the question', () => over.length === 1);

      // No line of the log carries a value.
      assert.ok(lines.some((one) => one.includes('event-rules')), 'the log was listened to');
      for (const value of [key, fresh.key as string, alarm.key as string]) assert.ok(!lines.some((one) => one.includes(value)), 'the value of an address is in the log');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); } finally {
      endEventRulesApi(); _setNoticeDoorForTest(undefined); unhook();
      if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    }
  },
}];
