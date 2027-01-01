import assert from 'node:assert/strict';
import { join } from 'node:path';
import { EventRuleStore } from '../../../event-rules/store.js';
import { simWorldScenarios as noticeScenarios } from '../nexus/RULE-NOTICE-OPENS-MY-LINK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64478-PROOF',
  title: 'The notice destination and newer rule conditions work together',
  async run(ctx) {
    try {
      const notice = await noticeScenarios[0]!.run(ctx);
      if (!notice.ok) return notice;
      const dir = join(ctx.universeRoot, 'combined-rule');
      let store = new EventRuleStore(dir);
      try {
        const more = { open: 'https://maps.example/meeting', late: 3, when: { zone: 'UTC', comparisons: [{ field: 'place', op: 'is', value: 'office' }] } } as const;
        const input = { name: 'Arrival', trigger: 'phone' as const, action: 'notify' as const, fields: ['place'], more };
        const id = store.add(input).rule.id;
        assert.deepEqual(store.rules().find(rule => rule.id === id)?.more, more);
        assert.throws(() => store.add({ ...input, more: { ...more, open: 'javascript:alert(1)' } }), /open/);
        assert.throws(() => store.add({ ...input, fields: [] }), /more/);
        store.close();
        store = new EventRuleStore(dir);
        assert.deepEqual(store.rules().find(rule => rule.id === id)?.more, more);
        assert.equal(store.rules().length, 1);
      } finally { store.close(); }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
