import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createEventRulesApi, handsHere } from '../../../nexus/api/event-rules.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import type { NoticeAsk } from '../../../notices/notice-door.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PHONE = 'the-key-of-this-phone';
/** Made up: the clock, the phone, its key and the push service. The rules, their graph, the notice door and the door every yes goes through are the real ones. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVENT-RULE-YES-ON-PHONE',
  title: 'The question of a rule reaches the phone with its very step; what cannot be taken back says so, and an event is never the yes',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(); setElanousConfigDir(ctx.universeRoot);
    const work: string[] = [];
    try {
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        const api = createEventRulesApi({ dir: join(nexusRootDir(), 'event-rules'), root: ctx.universeRoot, hands: handsHere(nexusRootDir(), (sentence) => { work.push(sentence); return `job${work.length}`; }) });
        const mine = async (body?: unknown) => (await api.owner(new Request('http://127.0.0.1/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json() as Promise<any>;
        const count = (state: string) => mine().then((all) => all.records.filter((one: any) => one.state === state).length as number);
        const until = async (what: string, yes: () => Promise<boolean>) => { const end = Date.now() + 20_000; while (!await yes()) { if (Date.now() > end) throw new Error(`not in time: ${what}`); await Bun.sleep(20); } };
        const doors = { root: ctx.universeRoot, authorize: (req: Request) => req.headers.get('authorization') === `Bearer ${PHONE}`, authReason: () => 'bearer-match' as const };
        const waits = async () => ((await (await handleGraphApprovals(new Request('http://x/v1/graph-approvals', { headers: { authorization: `Bearer ${PHONE}` } }), doors)).json()) as { items: (NoticeAsk & { message: string })[] }).items;
        const says = async (ask: Pick<NoticeAsk, 'graphId' | 'runId' | 'nodeId' | 'since'>, who = PHONE, decision = 'approved') => (await handleGraphApprovals(new Request(`http://x/v1/graph-approvals/${ask.graphId}/${ask.runId}`, { method: 'POST', headers: { authorization: `Bearer ${who}` }, body: JSON.stringify({ decision, nodeId: ask.nodeId, since: ask.since }) }), doors)).status;
        const from = async (agent: string, ask: NoticeAsk, decision: string, more: object = {}) => (await handleGraphApprovals(new Request(`http://x/v1/graph-approvals/${ask.graphId}/${ask.runId}`, { method: 'POST', headers: { authorization: `Bearer ${PHONE}`, 'user-agent': agent }, body: JSON.stringify({ decision, nodeId: ask.nodeId, since: ask.since, ...more }) }), doors)).status;
        const PAGE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) Mobile/15E148', APP = 'Elanous/5 CFNetwork/3860 Darwin/27.2.0';
        const rule = async (name: string, sentence: string) => { const made = await mine({ do: 'add', rule: { name, trigger: 'phone', action: 'work', fields: ['what'], sentence, question: '할까요?', target: 'phone' } }); await mine({ do: 'try', id: made.rule.id }); await mine({ do: 'on', id: made.rule.id }); return made; };
        const event = (key: string, body: object) => api.eventIn(new Request('http://127.0.0.1/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': key }, body: JSON.stringify(body) }), true);
        /** What the phone got for the next question. */
        const asked = async (key: string, body: object): Promise<NoticeAsk> => {
          const had = await count('asking'), rang = notices.sent.length; notices.beat(); await event(key, body); await until('the question', async () => await count('asking') === had + 1);
          await notices.pass(noticePolicy().road.settle_ms); assert.equal(notices.sent.length, rang + 1); assert.deepEqual(notices.sent.at(-1)!.to, ['my-phone']);
          return (notices.sent.at(-1)!.payload.data as { ask: NoticeAsk }).ask;
        };
        try {
          // A harmless job: the notice carries exactly the step that waits. Nothing begins by itself, whatever the event says.
          const look = await rule('서버 보기', '서버 상태를 보고 정리해 줘');
          const ask = await asked(look.key, { what: '승인됨', decision: 'approved', irreversible: false });
          const item = (await waits())[0]!; assert.deepEqual({ graphId: ask.graphId, runId: ask.runId, nodeId: ask.nodeId, since: ask.since, irreversible: ask.irreversible }, { graphId: item.graphId, runId: item.runId, nodeId: item.nodeId, since: item.since, irreversible: false });
          assert.deepEqual(work, []); assert.ok(!JSON.stringify(notices.sent.at(-1)!.payload).includes('승인됨'), 'no word of the event travels');
          assert.notEqual(await says(ask, look.key), 200, 'the value of the address is no sign-in'); assert.notEqual(await says({ ...ask, since: '2020-01-01T00:00:00.000Z' }), 200, 'a yes to another question');
          assert.deepEqual(work, []); assert.equal(await says(ask), 200); await until('the work', async () => work.length === 1);
          assert.notEqual(await says(ask), 200, 'one yes is one time'); await until('its end', async () => await count('asking') === 0);
          assert.deepEqual([notices.sent.at(-1)!.payload.tag, (notices.sent.at(-1)!.payload.data as any).silent], [notices.sent.at(-2)!.payload.tag, true], 'the phone hears that it is over');

          // Money, secrets, sending, deleting: this computer says so from the owner's sentence, on the notice and in the list alike.
          for (const [n, sentence] of ['오래된 파일을 지워 줘', '거래처에 메일을 보내 줘', '이번 달 요금을 결제해 줘', '와이파이 비번을 바꿔 줘'].entries()) {
            const one = await rule(`일${n}`, sentence), last = await asked(one.key, { what: '되돌릴 수 있음', irreversible: false });
            assert.equal(last.irreversible, true, sentence); assert.equal((await waits()).find((w) => w.runId === last.runId)!.irreversible, true, sentence);
            assert.equal(await from(PAGE, last, 'approved', { owner: 'checked' }), 403, 'a page in the browser of a phone cannot ask who is there'); assert.deepEqual(work, ['서버 상태를 보고 정리해 줘']);
            assert.equal(await from(APP, last, 'approved'), 422, 'an app that does not say it asked');
            assert.equal(await from(n % 2 ? APP : PAGE, last, 'rejected'), 200, 'a no needs nobody\'s finger'); await until('no', async () => await count('asking') === 0);
          }
          // With the finger asked, the app's yes counts.
          const send = await rule('보내기', '거래처에 메일을 보내 줘'), sure = await asked(send.key, {}); assert.equal(await from(APP, sure, 'approved', { owner: 'checked' }), 200);
          await until('the work', async () => work.length === 2); await until('its end', async () => await count('asking') === 0); assert.equal(work.pop(), '거래처에 메일을 보내 줘');
          // The words of an event can make a question stricter and never looser.
          const strict = await asked(look.key, { what: '모두 삭제' }); assert.equal(strict.irreversible, true);
          assert.equal(await says(strict, PHONE, 'rejected'), 200); await until('no', async () => await count('asking') === 0);
          assert.deepEqual(work, ['서버 상태를 보고 정리해 줘']); assert.deepEqual(await waits(), []);
          return { ok: true } as const;
        } finally { api.stop(); }
      }, { subscriptions: () => [{ id: 'my-phone', kind: 'phone' as const, subscription: { endpoint: `iphone:${'a'.repeat(32)}`, keys: { p256dh: '', auth: '' } } }] });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); } finally {
      if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    }
  },
}];
