import assert from 'node:assert/strict';
import { runChain } from '../fleet/capsule-e2e-chain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-E2E-SCENE-EDGES',
  title: 'Unknown-brain refusal and PTY entrance through fleet batch and harvest',
  async run(ctx) {
    const outcomes: Record<string, string> = {};
    const record = (name: string, reason: string) => {
      ctx.recorder.event(name, { reason });
      outcomes[name] = reason;
    };
    await runChain(ctx.universeRoot, record, 'unknown');
    // src/self-implement/seams.ts supplies ELANOUS_HARNESS_ENTRANCE in the PTY child environment.
    await runChain(ctx.universeRoot, record, 'pty');
    assert.deepEqual(outcomes, {
      'bash-unknown': 'place/brain-unresolved',
      'bash-pty': 'ok',
    });
    return { ok: true };
  },
}];
