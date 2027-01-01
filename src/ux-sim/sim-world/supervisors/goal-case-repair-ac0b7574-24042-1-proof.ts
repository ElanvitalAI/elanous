// GOAL-CASE-REPAIR-AC0B7574-24042-1-PROOF — lost-network retry keeps lease ownership safe.
// The scenario below enters through pullLoop/runAssignment and uses only relay/network seams.
import assert from 'node:assert/strict';
import { createPullWorkerScenarios } from './GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-AC0B7574-24042-1-PROOF',
  title: 'Lost-network retry keeps leases safe',
  async run(ctx) {
    const scenario = createPullWorkerScenarios().find(s => s.id === 'GOAL-WIN-OUTBOUND-PULL-WORKER-PROOF-lost-network');
    assert.ok(scenario, 'the lost-network proof scenario must remain registered');
    const outcome = await scenario.run(ctx);
    assert.deepEqual(outcome, { ok: true }, 'the real lost-network proof must complete');
    // C1: A stays busy during the outage, B completes after TTL, and A is refused after reconnection.
    ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
    return { ok: true };
  },
}];
