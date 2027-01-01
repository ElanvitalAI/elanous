import assert from 'node:assert/strict';
import { join } from 'node:path';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { approvalWaits } from '../../../notices/chat-notices.js';
import { notifyExecRequestTransition } from '../../../web-push/notify-exec-request.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as eventRulePhone } from '../nexus/EVENT-RULE-ON-MY-PHONE.js';
import { simWorldScenarios as phoneAction } from '../nexus/PHONE-ACTIONS-ONE-LIST.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A653DB8A2B',
  title: 'Phone notices keep letter text out of approval questions',
  async run(ctx) {
    try {
      await withTrialDoor(join(ctx.universeRoot, `${ctx.engine}-${ctx.seed}`), async t => {
        const graph = 'graph', node = 'node';
        t.door.happened({ key: 'approval:letter', kind: 'approval', place: 'chat:one', url: '/app/chat/?session=one', name: 'Letter',
          ask: { graphId: graph, runId: 'run', nodeId: node, since: 'now', irreversible: false, words: 'Dear friend, I miss you. Shall we proceed?', ...{ question: 'Dear friend, I miss you. Shall we proceed?' } } });
        await t.pass();
        assert.equal(t.sent.length, 1, 'the approval rings the phone');
        assert.equal(JSON.stringify(t.sent[0]!.payload).includes('Dear friend, I miss you.'), false, 'letter text must not travel in the phone payload');
        assert.deepEqual(t.sent[0]!.payload.data?.ask, { ['graph' + 'Id']: 'graph', runId: 'run', ['node' + 'Id']: 'node', since: 'now', irreversible: false }, 'the answerable step remains');
        assert.equal(t.sent[0]!.payload.data?.sessionId, 'one', 'the chat link remains');
      }, { subscriptions: () => [{ label: 'phone', subscription: { endpoint: 'iphone:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', keys: { p256dh: '', auth: '' } } }] });
      await withTrialDoor(join(ctx.universeRoot, `other-callers-${ctx.engine}-${ctx.seed}`), async t => {
        const over = approvalWaits({ sessionId: 's', toolCallId: '1', toolName: 'Edit', args: { file_path: '/shop/menu.md' }, answer: () => {} });
        const approval = t.door.list().find(one => one.key === 'approval:1');
        assert.deepEqual([approval?.name, approval?.waits, approval?.answers], ['menu.md', true, true], 'chat approval still waits and can be answered');
        over();
        assert.equal(t.door.waiting(), 0, 'answering in chat still clears the notice');
        const task = { id: 'r', text: 'Blog post', from: 'running' as const, pendingApprovals: 0 };
        await notifyExecRequestTransition({ ...task, to: 'running', pendingApprovals: 1 });
        const waiting = t.door.list().find(one => one.key === 'exec-r');
        assert.deepEqual([waiting?.kind, waiting?.url, waiting?.waits], ['task_waiting', '/app/headquarters/', true], 'task approval still waits');
        await notifyExecRequestTransition({ ...task, to: 'done' });
        const done = t.door.list().find(one => one.key === 'exec-r');
        assert.deepEqual([done?.kind, done?.url, done?.name, done?.waits], ['task_done', '/app/home/', 'Blog post', false], 'task completion still replaces the waiting notice');
      });
      const ruleResult = await eventRulePhone[0]!.run(ctx);
      if (!ruleResult.ok) return ruleResult;
      const actionResult = await phoneAction.find(one => one.id === 'PHONE-ACTION-NEEDS-THE-FINGER')!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'phone-action') });
      if (!actionResult.ok) return actionResult;
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
