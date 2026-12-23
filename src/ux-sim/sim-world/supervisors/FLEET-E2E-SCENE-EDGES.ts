import assert from 'node:assert/strict';
import { runChain } from '../fleet/capsule-e2e-chain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-E2E-SCENE-EDGES',
  title: 'Unknown-brain S1 refusal is asserted from the real fleet batch entry through the envelope and harvest ledger',
  async run(ctx) {
    const outcomes: Record<string, string> = {};
    const record = (name: string, reason: string) => {
      ctx.recorder.event(name, { reason });
      outcomes[name] = reason;
    };
    await runChain(ctx.universeRoot, record, 'unknown');
    assert.deepEqual(outcomes, {
      'bash-unknown': 'place/brain-unresolved',
    });
    return { ok: true };
  },
}];
