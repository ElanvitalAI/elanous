import assert from 'node:assert/strict';
import { readyRuleTemplates, availableReadyRuleTemplates } from '../../../event-rules/ready.js';
import { simWorldScenarios as original } from '../nexus/READY-RULES-TO-START.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Exercise the shipped examples and the original owner API boundary in one isolated universe. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-64383-PROOF',
  title: 'Six ready examples and the connected-rule lifecycle',
  async run(ctx) {
    try {
      const all = readyRuleTemplates();
      assert.deepEqual(all.map((one) => one.id), [
        'morning-reading', 'office-arrival', 'server-sick',
        'long-work', 'order-arrives', 'parcel-mail',
      ]);
      assert.equal(new Set(all.map((one) => one.id)).size, 6);
      for (const template of all) {
        assert.ok(template.title && template.description);
        assert.ok(['name', 'place', 'sentence'].includes(template.blank));
      }
      assert.deepEqual(availableReadyRuleTemplates().map((one) => one.id), all.filter((one) => one.rule.trigger !== 'mail').map((one) => one.id));
      // The original scene checks the actual API's list, add, try, enable and persistence boundaries.
      return await original[0]!.run(ctx);
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
