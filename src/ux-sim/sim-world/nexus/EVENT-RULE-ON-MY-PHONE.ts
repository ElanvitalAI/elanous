import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createEventRulesApi, handsHere } from '../../../nexus/api/event-rules.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { notifyExecRequestTransition } from '../../../web-push/notify-exec-request.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Made up: the clock, the person's computer and phone, and the push service. The rules, what they reach, and the one notice door are the real ones. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVENT-RULE-ON-MY-PHONE',
  title: 'What a rule says arrives on the phone when the person set it so, also while they are at a computer',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(); setElanousConfigDir(ctx.universeRoot);
    const work: string[] = []; let phones = [{ id: 'my-phone', kind: 'phone' as const, subscription: { endpoint: `iphone:${'a'.repeat(32)}`, keys: { p256dh: '', auth: '' } } }];
    const laptop = { id: 'my-laptop', kind: 'computer' as const, subscription: { endpoint: 'https://push.example/laptop', keys: { p256dh: '', auth: '' } } };
    try {
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        const api = createEventRulesApi({ dir: join(nexusRootDir(), 'event-rules'), root: ctx.universeRoot, phones: () => notices.door.phonesHere(), hands: handsHere(nexusRootDir(), (sentence) => { work.push(sentence); return `job${work.length}`; }) });
        const mine = async (body?: unknown) => (await api.owner(new Request('http://127.0.0.1/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json() as Promise<any>;
        const state = async (id: string, want: string) => { const end = Date.now() + 20_000; for (;;) { const one = (await mine()).records.find((r: any) => r.rule === id); if (one?.state === want) return one; if (Date.now() > end) throw new Error(`${id}: ${one?.state} is not ${want}`); await Bun.sleep(20); } };
        const rule = async (more: object) => { const made = await mine({ do: 'add', rule: { trigger: 'phone', action: 'notify', fields: ['what'], ...more } }); await mine({ do: 'try', id: made.rule.id }); await mine({ do: 'on', id: made.rule.id }); return made; };
        const event = (key: string, what: string) => api.eventIn(new Request('http://127.0.0.1/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': key }, body: JSON.stringify({ what }) }), true);
        const settle = noticePolicy().road.settle_ms;
        try {
          assert.equal((await mine({ do: 'add', rule: { name: 'x', trigger: 'phone', action: 'notify', target: 'watch' } })).error, 'action');
          const here = await rule({ name: '여기' }), there = await rule({ name: '폰으로', target: 'phone' });
          assert.deepEqual([here.rule.target, there.rule.target, (await mine()).phones], ['here', 'phone', 1]);

          // The person is at the computer. Only the rule that says so goes to the phone.
          notices.beat(); await event(here.key, '하나'); await state(here.rule.id, 'done'); await notices.pass(settle);
          assert.equal(notices.sent.length, 0); assert.equal(notices.beat().show.length, 1, 'the computer shows its own');
          await event(there.key, '비밀스러운 말'); await state(there.rule.id, 'done'); await notices.pass(settle);
          assert.equal(notices.beat().show.length, 0, 'the computer stays silent'); assert.deepEqual(notices.sent.map((one) => one.to), [['my-phone']]);
          const said = JSON.stringify(notices.sent[0]!.payload); assert.ok(!said.includes('비밀스러운') && !said.includes('폰으로'), 'a locked screen shows no word of the event');
          assert.ok(notices.sent[0]!.payload.url?.includes(there.rule.id), 'it opens the rule');

          // A headquarters sends its own phone only the kinds named for it: what the person set to the phone is one of them, the rest is not.
          const { noticePushPolicy } = await import('../../../notices/notice-push-policy.js');
          const listed = (name: string) => noticePushPolicy.headquarters.kinds.includes(notices.door.list().find((one) => one.name === name)!.kind);
          assert.deepEqual([listed('폰으로'), listed('여기')], [true, false]);

          // Work of such a rule: the question comes to the phone, and so does its end. Another job is told as always.
          const does = await rule({ name: '정리', action: 'work', sentence: '새 문서를 분류해 줘', target: 'phone' });
          assert.equal(does.rule.results, false, 'a new rule keeps its result to itself');
          assert.equal((await mine({ do: 'results', id: there.rule.id })).error, 'action', 'a rule without work has no result');
          notices.beat(); await event(does.key, '햇살이 스며드는 창가에서 기다릴게'); const asking = await state(does.rule.id, 'asking'); await notices.pass(settle);
          assert.equal(notices.sent.length, 2); assert.deepEqual(work, []);
          // The rule owner's words stay specific; incoming event text never goes to the phone.
          const asked = notices.sent[1]!.payload.data?.ask as { words?: string }; assert.equal(asked.words, '새 문서를 분류해 줘 · 할까요?'); assert.ok(!JSON.stringify(notices.sent[1]).includes('햇살이 스며드는 창가에서 기다릴게'));
          const { decideGraphApproval } = await import('../../../graph-runner/runner.js'); decideGraphApproval('event-rule-run', asking.run, 'approved', 'scene', ctx.universeRoot);
          await state(does.rule.id, 'done'); assert.deepEqual(work, ['새 문서를 분류해 줘']);
          // The result comes to the phone only after the person pressed it at this very rule; before, its job is told like any other.
          const { ruleOfJob } = await import('../../../event-rules/inside.js');
          assert.equal(ruleOfJob('job1')?.told, false); assert.equal((await mine({ do: 'results', id: does.rule.id })).rule.results, true); assert.deepEqual(ruleOfJob('job1'), { id: does.rule.id, name: '정리', told: true });
          assert.equal((await mine({ do: 'no-results', id: does.rule.id })).rule.results, false); assert.equal(ruleOfJob('job1')?.told, false); await mine({ do: 'results', id: does.rule.id });
          assert.equal(ruleOfJob('other'), null);
          const rang = notices.sent.length; notices.beat();
          await notifyExecRequestTransition({ id: 'job1', text: '오늘 일을 정리해 줘', from: 'running', to: 'done', pendingApprovals: 0 });
          await notifyExecRequestTransition({ id: 'other', text: '다른 일', from: 'running', to: 'done', pendingApprovals: 0 }); await notices.pass(settle);
          assert.deepEqual(notices.sent.slice(rang).map((one) => [one.to, one.payload.tag]), [[['my-phone'], 'exec-job1']]);

          // The same work when it fails rings too, by a kind a headquarters may send. Without the press neither end rings the phone, also when nobody is at the computer; the list has it.
          const calls = (id: string, to: 'done' | 'failed') => notifyExecRequestTransition({ id, text: '오늘 일을 정리해 줘', from: 'running', to, pendingApprovals: 0 });
          const { noticePushPolicy: hq } = await import('../../../notices/notice-push-policy.js');
          for (const to of ['done', 'failed'] as const) {
            await mine({ do: 'results', id: does.rule.id }); let had: number = notices.sent.length; await calls('job1', to); await notices.pass(settle);
            assert.equal(notices.sent.length, had + 1, to); assert.ok(hq.headquarters.kinds.includes(notices.sent.at(-1)!.payload.kind!), to);
            await mine({ do: 'no-results', id: does.rule.id }); await notices.pass(5 * 60_000); await notices.pass(settle); had = notices.sent.length; await calls('job1', to); await notices.pass(settle); await notices.pass(settle);
            assert.equal(notices.sent.length, had, `${to}: nobody asked for it`); assert.ok(notices.door.list().some((one) => one.key === 'exec-job1' && one.kind === (to === 'done' ? 'event_rule_work_done' : 'event_rule_work_failed')));
          }

          // Without a phone nothing rings, no browser of a computer stands in, and it stays in the list.
          phones = []; assert.equal((await mine()).phones, 0); const quiet = notices.sent.length;
          notices.beat(); await event(there.key, '둘'); await state(there.rule.id, 'done'); await notices.pass(settle); await notices.pass(settle);
          assert.equal(notices.sent.length, quiet); assert.ok(notices.door.list().some((one) => one.name === '폰으로' && !one.over));
          return { ok: true } as const;
        } finally { api.stop(); }
      }, { subscriptions: () => [...phones, laptop] });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); } finally {
      if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir();
    }
  },
}];
