import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// not-policy: counts and polling bounds below are scenario fixtures, not product limits.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-SAME-ORDER-NEW-STATE',
  title: 'A new order state is new, a repeated state is counted',
  async run(ctx) {
    let runs = 0;
    const api = createEventRulesApi({ dir: join(ctx.universeRoot, 'rules'), root: ctx.universeRoot,
      hands: { notify() { runs++; }, keep() {}, async work() { return 'work'; }, asks() {}, answered() {} }, phones: () => 0 });
    const post = (body: unknown) => api.owner(new Request('http://localhost/v1/event-rules', { method: 'POST', body: JSON.stringify(body) }));
    try {
      const made = await (await post({ do: 'add', rule: { name: 'Order', trigger: 'server', action: 'notify', fields: ['state'], more: { stateField: 'state' } } })).json() as any;
      assert.ok(made.key, 'expected an event key, saw none');
      for (const action of ['try', 'on']) assert.equal((await post({ do: action, id: made.rule.id })).status, 200, `expected ${action} to succeed`);
      const send = async (state: string) => api.eventIn(new Request('http://localhost/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': made.key, 'x-event-id': 'order-1' }, body: JSON.stringify({ state }) }), true);
      for (const [state, expected] of [['ordered', 'taken'], ['paid', 'taken'], ['paid', 'again']] as const) {
        const result = await (await send(state)).json() as { result: string };
        assert.equal(result.result, expected, `expected ${state} to be ${expected}, saw ${result.result}`);
      }
      // Allow the shipped asynchronous pump to complete.
      for (let i = 0; i < 100 && runs < 2; i++) await Bun.sleep(10); // wait-reason: the event pump runs asynchronously
      assert.equal(runs, 2, `expected two runs, saw ${runs}`);
      const listed = await (await api.owner(new Request('http://localhost/v1/event-rules'))).json() as any;
      const rule = listed.rules.find((r: { id: string }) => r.id === made.rule.id);
      assert.equal(rule.duplicates, 1, `expected one repeat, saw ${rule.duplicates}`);
      const legacy = await (await post({ do: 'add', rule: { name: 'Legacy', trigger: 'server', action: 'notify', fields: ['state'] } })).json() as any;
      assert.deepEqual(legacy.rule.more, {}, `expected legacy settings empty, saw ${JSON.stringify(legacy.rule.more)}`);
      const file = await (await post({ do: 'export-settings' })).text();
      const preview = await (await post({ do: 'preview-settings', file })).json() as any;
      const legacyIndex = preview.rules.find((r: { name: string }) => r.name === 'Legacy');
      assert.ok(legacyIndex, 'expected legacy rule in settings file, saw none');
      const imported = await (await post({ do: 'import-settings', file, selection: [{ index: legacyIndex.index, duplicate: 'both' }] })).json() as any;
      assert.equal(imported.imported?.length, 1, `expected one imported legacy rule, saw ${JSON.stringify(imported)}`);
      const oldRule = imported.imported[0];
      for (const action of ['try', 'on']) assert.equal((await post({ do: action, id: oldRule.rule.id })).status, 200);
      const oldSend = async (state: string) => (await api.eventIn(new Request('http://localhost/v1/event-rules/in', { method: 'POST', headers: { 'x-event-key': oldRule.key, 'x-event-id': 'old-order' }, body: JSON.stringify({ state }) }), true)).json() as Promise<{ result: string }>;
      assert.equal((await oldSend('ordered')).result, 'taken');
      assert.equal((await oldSend('paid')).result, 'again');
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { api.stop(); }
  },
}];
