import assert from 'node:assert/strict';
import { simWorldScenarios as combined } from './GOAL-FAIL-STRUCT-BCFBDFD70343C986E5CB-13032-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63493-PROOF',
  title: 'Capsule security and large listings both work',
  async run(ctx) {
    const events: string[] = [];
    const recorder = ctx.recorder;
    const result = await combined[0]!.run({ ...ctx, recorder: { ...recorder, event(name, data) { events.push(name); recorder.event(name, data); } } });
    assert.deepEqual(result, { ok: true });
    assert.equal(events.filter(name => name === 'security-proof').length, 4);
    assert.equal(events.filter(name => name === 'shipping-security.large-listing').length, 1);
    return { ok: true };
  },
}];
