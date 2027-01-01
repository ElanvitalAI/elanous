import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { _setOwnCallOutsideForTest } from '../../../actions/own-calls.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { makePhoneInvite, claimPhoneInvite } from '../../../auth/phone-keys.js';
import { endActions, handleActions } from '../../../nexus/api/actions.js';
import { createEventRulesApi, handsHere } from '../../../nexus/api/event-rules.js';
import { EVENT_RULE_GRAPH } from '../../../event-rules/policy.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';

type Answer = Record<string, any>;
const SECRET = 'vault-only-token-Q7x9';

/** The phone and the outside network are played; both action and approval use their shipped routes. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACTION-CALLS-MY-ADDRESS',
  title: 'A service call waits for this phone, keeps its address secret, and refuses unsafe or unanswered calls',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    const calls: { host: string; address: string; path: string; method: string; body: string }[] = [];
    let network: 'public' | 'private' | 'redirect' | 'timeout' = 'public';
    _setOwnCallOutsideForTest({
      lookup: async () => [{ address: network === 'private' ? '127.0.0.1' : '8.8.8.8', family: 4 }],
      request: async (call) => {
        calls.push(call);
        if (network === 'timeout') return new Promise(() => {});
        return network === 'redirect' ? { status: 302, firstLine: 'redirect' } : { status: 202, firstLine: 'received\nignored' };
      },
    });
    const rules = createEventRulesApi({ dir: join(nexusRootDir(), 'event-rules'), root: ctx.universeRoot, hands: handsHere(nexusRootDir(), () => 'played-brain') });
    try {
      return await (async () => {
        const phone = fingerPhone(), invite = makePhoneInvite({ dir: ctx.universeRoot });
        const claim = claimPhoneInvite(invite.code, 'scene-phone', { dir: ctx.universeRoot, finger: phone.given.key });
        if (!claim) throw new Error('expected phone enrollment, saw failure');
        const headers = { authorization: `Bearer ${claim.key}` };
        const doors = { root: ctx.universeRoot, authorize: () => true, authReason: () => 'temp-token' as const };
        const action = async (path: string, body?: object) => {
          const req = new Request(`http://127.0.0.1${path}`, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
          const res = await handleActions(req, { root: ctx.universeRoot, work: () => 'played-brain' }, { inside: async () => new Response(null, { status: 404 }), runs: () => 0 });
          if (!res) throw new Error(`action route missing: ${path}`);
          return { status: res.status, body: await res.json() as Answer };
        };
        const owner = async (body?: object) => {
          const res = await rules.owner(new Request('http://127.0.0.1/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}));
          return { status: res.status, body: await res.json() as Answer };
        };
        const graph = async (path: string, body?: object) => {
          const res = await handleGraphApprovals(new Request(`http://127.0.0.1${path}`, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }), doors);
          return { status: res.status, body: await res.json() as Answer };
        };
        const until = async (description: string, condition: () => Promise<boolean>, ms = 17_000) => { // wait-reason: approval and an unanswered external service finish asynchronously
          const end = Date.now() + ms;
          while (!await condition()) { if (Date.now() > end) throw new Error(`${description}: expected true, saw false`); await Bun.sleep(40); }
        };
        const waitAsk = async (id: string) => {
          let found: Answer | undefined;
          await until('approval is shown', async () => { const list = await graph('/v1/graph-approvals'); found = (list.body.items as Answer[]).find((item) => item.runId === id); return !!found; });
          return found!;
        };
        const yes = async (ask: Answer) => {
          const path = `/v1/graph-approvals/${ask.graphId}/${ask.runId}`;
          const body = { decision: 'approved', nodeId: ask.nodeId, since: ask.since };
          const unsigned = await graph(path, body);
          assert.equal(unsigned.status, 422, 'expected a finger challenge, saw another result');
          assert.ok(unsigned.body.ask, 'expected a bound finger challenge, saw none');
          const signed = await graph(path, { ...body, finger: phone.yes(unsigned.body.ask) });
          assert.equal(signed.status, 200, 'expected signed approval, saw rejection');
        };
        const record = async (id: string) => {
          const list = await action('/v1/actions');
          return (list.body.actions as Answer[]).find((one) => one.id === id)?.lastCall as Answer | undefined;
        };
        const start = async (id: string, qty = 'two') => {
          const result = await action('/v1/actions/run', { action: id, with: { values: { qty } } });
          assert.equal(result.status, 409, `expected a pending question, saw status ${result.status} error ${result.body.error ?? 'none'}`);
          const ask = await waitAsk(result.body.ask.runId);
          assert.ok(ask.message.includes('hooks.example.com') && ask.message.includes('item') && ask.message.includes('qty'), 'expected host and both value names in the question, saw them missing');
          assert.equal(ask.message.includes(SECRET), false, 'expected the secret hidden in the question, saw it');
          return ask;
        };
        const saved = await action('/v1/actions', { title: '창고에 알림', address: `https://hooks.example.com/hook?token=${SECRET}`, method: 'POST', values: { item: 'box' }, blanks: ['qty'] });
        assert.equal(saved.status, 201, 'expected a saved HTTPS action, saw an error');
        const id = saved.body.id as string;
        const beforeYes = await start(id);
        assert.equal(calls.length, 0, 'expected no outside call before yes, saw one');
        await yes(beforeYes);
        await until('the approved call is recorded', async () => (await record(id))?.result === 'answered');
        assert.equal(calls.length, 1, 'expected exactly one approved call, saw a different count');
        assert.equal(calls[0]!.host, 'hooks.example.com', 'expected the approved host, saw another');
        assert.deepEqual(JSON.parse(calls[0]!.body), { item: 'box', qty: 'two' }, 'expected only the named values, saw different values');
        assert.deepEqual([(await record(id))?.status, (await record(id))?.firstLine], [202, 'received'], 'expected the status and first line in the record, saw different data');
        const privateSave = await action('/v1/actions', { title: 'private', address: 'https://169.254.169.254/', method: 'POST', values: {}, blanks: [] });
        assert.equal(privateSave.status, 400, 'expected private address refused at save, saw acceptance');
        const again = await start(id, 'three'); network = 'private'; await yes(again);
        await until('private DNS refusal is recorded', async () => (await record(id))?.result === 'failed');
        assert.equal(calls.length, 1, 'expected no call after DNS became private, saw one');
        network = 'redirect'; const redirect = await start(id, 'four'); await yes(redirect);
        await until('redirect refusal is recorded', async () => (await record(id))?.result === 'failed' && calls.length === 2);
        assert.equal(calls.length, 2, 'expected one request and no redirect follow, saw another request');
        network = 'timeout'; const timed = await start(id, 'five'), started = Date.now(); await yes(timed);
        await until('ten second timeout is recorded', async () => (await record(id))?.result === 'timeout');
        assert.ok(Date.now() - started >= 9_500, 'expected ten seconds before timeout, saw an early timeout');
        await Bun.sleep(350); assert.equal(calls.length, 3, 'expected no automatic retry after timeout, saw another call');
        network = 'public';
        const made = await owner({ do: 'add', rule: { name: '창고 규칙', trigger: 'phone', action: 'run', actionId: id, fields: [], values: { qty: 'rule' }, bindings: {}, target: 'phone', consent: 'ask' } });
        assert.equal(made.status, 200, 'expected rule creation, saw an error');
        const ruleId = made.body.rule.id as string;
        await owner({ do: 'try', id: ruleId }); await owner({ do: 'on', id: ruleId });
        const delivered = await rules.eventIn(new Request('http://127.0.0.1/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': made.body.key }, body: '{}' }), true);
        assert.ok(delivered.ok, 'expected the rule event accepted, saw an error');
        let ruleAsk: Answer | undefined;
        await until('rule approval is shown', async () => { const list = await graph('/v1/graph-approvals'); ruleAsk = (list.body.items as Answer[]).find((item) => item.graphId === EVENT_RULE_GRAPH); return !!ruleAsk; });
        assert.ok(ruleAsk!.message.includes('hooks.example.com') && ruleAsk!.message.includes('item') && ruleAsk!.message.includes('qty'), 'expected host and value names in rule question, saw them missing');
        assert.equal(ruleAsk!.message.includes(SECRET), false, 'expected secret absent from rule question, saw it');
        assert.equal(calls.length, 3, 'expected no rule call before yes, saw one');
        await yes(ruleAsk!);
        await until('the approved rule calls once', async () => calls.length === 4);
        assert.deepEqual(JSON.parse(calls[3]!.body), { item: 'box', qty: 'rule' }, 'expected the rule values, saw different values');
        const list = await action('/v1/actions');
        assert.equal(JSON.stringify(list.body).includes(SECRET), false, 'expected the secret absent from the list, saw it');
        const actionDir = join(nexusRootDir(), 'actions');
        if (existsSync(actionDir)) for (const file of readdirSync(actionDir)) if (file.endsWith('.yaml')) assert.equal(readFileSync(join(actionDir, file), 'utf8').includes(SECRET), false, 'expected secret absent from action file, saw it');
        const recordDir = join(ctx.universeRoot, 'action-call-records');
        for (const file of readdirSync(recordDir)) assert.equal(readFileSync(join(recordDir, file), 'utf8').includes(SECRET), false, 'expected secret absent from the record, saw it');
        return { ok: true } as const;
      })();
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally {
      endActions(); rules.stop(); _setOwnCallOutsideForTest();
      if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    }
  },
}];
