import { evaluateVmStartEligibility } from '../../../resource-ledger/host-readiness.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VM-START-RESPECT-KEEPOFF-1',
  title: 'Keep-off and retired block VM starts regardless of keep-on',
  async run(ctx) {
    const cases = [
      { name: 'keep-off', vm: { eligible: true, keepOff: true, keepOn: false, state: 'active' }, expected: { eligible: false, reason: 'keep-off' } },
      { name: 'retired', vm: { eligible: true, keepOff: false, keepOn: false, state: 'retired' }, expected: { eligible: false, reason: 'retired' } },
      { name: 'retired-keep-on', vm: { eligible: true, keepOff: false, keepOn: true, state: 'retired' }, expected: { eligible: false, reason: 'retired' } },
      { name: 'both', vm: { eligible: true, keepOff: true, keepOn: true, state: 'active' }, expected: { eligible: false, reason: 'keep-off' } },
      { name: 'control', vm: { eligible: true, keepOff: false, keepOn: false, state: 'active' }, expected: { eligible: true } },
      { name: 'ineligible', vm: { eligible: false, keepOff: false, keepOn: true, state: 'active' }, expected: { eligible: false, reason: 'ineligible' } },
    ];
    for (const item of cases) {
      const actual = evaluateVmStartEligibility(item.vm);
      ctx.recorder.event('vm-start-decision', { name: item.name, actual });
      if (JSON.stringify(actual) !== JSON.stringify(item.expected)) {
        const reason = `${item.name}: expected ${JSON.stringify(item.expected)}, got ${JSON.stringify(actual)}`;
        return { ok: false, diff: reason, reason };
      }
    }
    return { ok: true };
  },
}];
