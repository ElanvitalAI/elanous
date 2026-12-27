// ORGAN-ACTION-VERIFY: the readback retry door must not bypass the failure parking gate.
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { runAction, type AgentBody, type AgentPorts, type BodyCtx } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';
import { verifyOrganActionPromise } from './promise-kept-organ-action-verify.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-ACTION-VERIFY',
  title: 'Readback retries respect the parked action gate',
  async run(ctx) {
    const card0 = loadCard('run-doctor');
    const card = { ...card0, rights: { ...card0.rights, actions: ['retry-loop'], cooldownMin: 0 } };
    let calls = 0, escalations = 0;
    const body: AgentBody = { observe: () => ({ kpi: null, subjects: [], facts: [] }), plan: () => [], actions: {
      'retry-loop': { describe: 'Retry a failed worker', run: () => { calls++; return { ok: false, line: 'failed' }; } },
    } };
    const memory = fileAgentMemory(join(ctx.universeRoot, 'organ-action'), card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => { escalations++; return null; }, beat: () => {} };
    const state = memory.readState();
    const obs = { kpi: null, subjects: [], facts: [] };
    const statuses: string[] = [];
    for (let i = 0; i < 4; i++) {
      const now = new Date(Date.parse('2026-12-23T00:00:00Z') + i * 60_000);
      const bodyCtx: BodyCtx = { now, card, state, recall: null, level: 'live' };
      const result = await runAction(card, body, ports, bodyCtx, obs, { action: 'retry-loop', target: 'HAND-25', why: 'worker should recover' }, card.address, { ignoreCooldown: true });
      statuses.push(result.status);
    }
    ctx.recorder.event('readback-retry-parking', { calls, escalations, statuses });
    if (calls !== 3 || escalations !== 1 || statuses.join(',') !== 'failed,failed,failed,parked') {
      return { ok: false, diff: `expected three calls, one escalation and a parked fourth; got ${calls}, ${escalations}, ${statuses.join(',')}` };
    }
    return verifyOrganActionPromise(ctx);
  },
}];
