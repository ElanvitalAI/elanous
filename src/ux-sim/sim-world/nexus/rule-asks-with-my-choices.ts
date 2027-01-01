import assert from 'node:assert/strict';
import { createEventRulesApi, handsHere } from '../../../nexus/api/event-rules.js';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { EventRuleStore } from '../../../event-rules/store.js';
import { createEventRules } from '../../../event-rules/run.js';
import { createEventDoor } from '../../../event-rules/door.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import type { EventRule } from '../../../event-rules/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'RULE-ASKS-WITH-MY-CHOICES',
  title: 'Rule questions keep private words off the lock screen',
  async run(ctx) {
    try {
      const api = createEventRulesApi({ dir: join(ctx.universeRoot, 'rules'), root: ctx.universeRoot, hands: handsHere(ctx.universeRoot, () => 'unused') });
      const request = (body: object) => api.owner(new Request('http://localhost/v1/event-rules', { method: 'POST', body: JSON.stringify(body) }));
      try {
        const choices = [{ label: 'Summarize', action: 'work', sentence: 'Summarize it' }, { label: 'Keep', action: 'run', actionId: 'keep' }, { label: 'Ignore', action: 'nothing' }];
        const rule = { name: 'Orders', trigger: 'phone', action: 'notify', fields: ['message'], more: { choices } };
        const response = await request({ do: 'add', rule });
        assert.equal(response.status, 200, 'three owner-defined choices should be accepted');
        const made = await response.json() as { rule: { id: string; more: { choices: unknown } } };
        assert.deepEqual(made.rule.more.choices, choices, 'choices preserve labels and fixed actions');
        const noNothing = await request({ do: 'add', rule: { ...rule, more: { choices: choices.slice(0, 2) } } });
        assert.equal(noNothing.status, 400, 'a rule without a do-nothing choice is refused');
        const tooMany = await request({ do: 'add', rule: { ...rule, more: { choices: [...choices, { label: 'Fourth', action: 'nothing' }, { label: 'Fifth', action: 'nothing' }] } } });
        assert.equal(tooMany.status, 400, 'five choices are refused');
        const injected = await request({ do: 'add', rule: { ...rule, more: { choices: [choices[2], { label: 'Injected', action: 'work', sentence: 'Do it', field: 'message' }] } } });
        assert.equal(injected.status, 400, 'event-field choice construction is refused');
      } finally { api.stop(); }
      const store = new EventRuleStore(join(ctx.universeRoot, 'choice-rules'));
      const work: string[] = [], actions: string[] = [];
      const rules = createEventRules({ root: ctx.universeRoot, store, hands: {
        notify: () => {}, keep: () => {}, asks: () => {}, answered: () => {},
        runAction: async rule => { actions.push(rule.actionId); return 'done'; },
        work: async sentence => { work.push(sentence); return 'work-1'; },
      } });
      try {
        const made = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices: [
          { label: 'Delete', action: 'work', sentence: 'Delete the order' },
          { label: 'Ignore', action: 'nothing' },
        ] } });
        store.tried(made.rule.id); store.switch(made.rule.id, true);
        const door = createEventDoor(store);
        assert.equal(door.take({ key: made.key, once: 'first', body: '{}' }).status, 202);
        assert.equal(door.take({ key: made.key, once: 'first', body: '{}' }).status, 200);
        await rules.pump();
        const answer = async (event: ReturnType<typeof store.records>[number], choice: string, agent: string) => {
          const state = JSON.parse(readFileSync(join(ctx.universeRoot, 'graph-runs', 'event-rule-run', `${event.run}.json`), 'utf8')) as { pending: { nodeId: string; since: string } };
          return handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/event-rule-run/${event.run}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': agent }, body: JSON.stringify({ decision: 'approved', choice, nodeId: state.pending.nodeId, since: state.pending.since }) }), { root: ctx.universeRoot, authorize: () => true, authReason: () => 'noauth', ruleChoiceCurrent: rules.choiceCurrent });
        };
        const first = store.records()[0]!;
        assert.equal((await answer(first, 'Delete', 'Mozilla/5.0 (iPhone) Mobile')).status, 403, 'a destructive choice requires the finger');
        assert.deepEqual(work, []);
        assert.equal((await answer(first, 'Delete', 'desktop')).status, 200);
        assert.equal((await answer(first, 'Delete', 'desktop')).status, 409);
        await rules.pump(); await rules.pump();
        assert.deepEqual(work, ['Delete the order'], 'the pressed choice runs once');
        assert.equal(door.take({ key: made.key, once: 'second', body: '{}' }).status, 202);
        await rules.pump();
        const second = store.records().find(event => event.id !== first.id)!;
        store.more(made.rule.id, { choices: [{ label: 'Other', action: 'work', sentence: 'Other work' }, { label: 'Ignore', action: 'nothing' }] });
        const gone = await answer(second, 'Delete', 'desktop');
        assert.equal(gone.status, 409);
        assert.deepEqual(await gone.json(), { error: 'choice-gone', message: '이 답은 이제 없어요' });
        await rules.pump();
        assert.deepEqual(work, ['Delete the order'], 'a removed choice runs nothing');
        store.more(made.rule.id, { choices: [{ label: 'Keep', action: 'run', actionId: 'keep' }, { label: 'Ignore', action: 'nothing' }] });
        assert.equal(door.take({ key: made.key, once: 'third', body: '{}' }).status, 202);
        await rules.pump();
        const third = store.records().find(event => event.id !== first.id && event.id !== second.id)!;
        assert.equal((await answer(third, 'Keep', 'desktop')).status, 200);
        assert.equal((await answer(third, 'Keep', 'desktop')).status, 409);
        await rules.pump(); await rules.pump();
        assert.deepEqual(actions, ['keep'], 'the selected saved action runs once');
        ctx.recorder.event('rule-choice-execution', { selected: 1, removed: 0 });
      } finally { rules.stop(); store.close(); }
      return await withTrialDoor(ctx.universeRoot, async ({ sent, pass }) => {
        const rule = { id: 'rule', name: 'Private order', sentence: 'Private instruction', question: 'Private question', more: {}, target: 'phone' } as EventRule;
        const id = 'test';
        handsHere(ctx.universeRoot, () => '').asks(rule, { id: 'event' } as never, { graphId: id, runId: id, nodeId: id, since: 'now', irreversible: false, words: 'Private instruction · Private question' });
        await pass();
        assert.equal(sent.length, 1, 'one rule question reaches the phone');
        const payload = JSON.stringify(sent[0]!.payload);
        assert.equal(payload.includes('Private instruction'), false, 'locked-screen notice must not contain the instruction');
        assert.equal(payload.includes('Private question'), false, 'locked-screen notice must not contain the question');
        assert.equal(payload.includes('Private order'), false, 'locked-screen notice must not contain the rule name');
        ctx.recorder.event('rule-notice-private', { pushes: sent.length });
        return { ok: true } as const;
      }, { subscriptions: () => [{ id: 'phone', kind: 'phone', subscription: { endpoint: 'iphone:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', keys: { p256dh: '', auth: '' } } }] });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, ...['C1', 'C2', 'C3'].map(suffix => ({ ...scenario, id: `RULE-ASKS-WITH-MY-CHOICES-${suffix}` }))];
