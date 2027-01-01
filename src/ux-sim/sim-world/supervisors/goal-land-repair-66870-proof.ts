import assert from 'node:assert/strict';
import { join } from 'node:path';
import { EventRuleStore } from '../../../event-rules/store.js';
import { simWorldScenarios as choiceScenes } from '../nexus/rule-asks-with-my-choices.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66870-PROOF',
  title: 'Choice execution and safe activation work together',
  async run(ctx) {
    try {
      const store = new EventRuleStore(join(ctx.universeRoot, 'unavailable-rules'));
      try {
        const choices = [{ label: 'Ignore', action: 'nothing' }];
        const id = store.add({ name: 'Order', trigger: 'phone', action: 'notify', more: { choices } }).rule.id;
        store.tried(id);
        assert.throws(() => store.switch(id, true), /more/);
        assert.equal(store.rule(id)?.on, false);
        assert.deepEqual(store.rule(id)?.more.choices, choices);
        const other = store.add({ name: 'Other', trigger: 'phone', action: 'notify' }).rule.id;
        store.tried(other);
        store.switch(other, true);
        assert.throws(() => store.more(other, { choices }), /more/);
        assert.equal(store.rule(other)?.more.choices, undefined);
      } finally { store.close(); }
      return await choiceScenes[0]!.run(ctx);
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
