import assert from 'node:assert/strict';
import { join } from 'node:path';
import { EventRuleStore } from '../../../event-rules/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as orderScenes } from '../nexus/RULE-SAME-ORDER-NEW-STATE.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64458-PROOF',
  title: 'New order states work alongside newer rule settings',
  async run(ctx) {
    const store = new EventRuleStore(join(ctx.universeRoot, 'combined-settings'));
    try {
      // source: #64458
      const more = { stateField: 'state', open: 'https://example.org/order', late: 10, when: { zone: 'UTC', comparisons: [{ field: 'state', op: 'is', value: 'paid' }] } } as const;
      const rule = store.add({ name: 'Order', trigger: 'server', action: 'notify', fields: ['state'], more }).rule;
      assert.deepEqual(store.rule(rule.id)?.more, more);
      assert.throws(() => store.add({ name: 'Invalid', trigger: 'server', action: 'notify', fields: [], more }));
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { store.close(); }
    return await orderScenes[0]!.run(ctx);
  },
}];
