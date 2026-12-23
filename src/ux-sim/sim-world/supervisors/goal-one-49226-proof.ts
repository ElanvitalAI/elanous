import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldScenarios as recovery } from '../ops/fu-recovery-98f7731b2fc7d707f353-20.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49226-PROOF',
  title: 'Review fleet recovery and unreadable queue',
  async run(ctx) {
    const result = await recovery[0]!.run(ctx);
    if (!result.ok) return result;
    const stateRoot = join(ctx.universeRoot, 'unreadable');
    const card = loadCard('review-loop');
    let starts = 0;
    const body = createReviewLoopBody({ stateRoot, card }, {
      landRows: () => null,
      fleetRoom: () => ({ review: [], judge: [] }),
      decide: () => { throw Error('No review should be selected'); },
      freeSlots: () => 2, result: () => null, alive: () => true, logTail: () => '',
      start: () => { starts++; return { ok: true, token: 'unexpected', pid: 1 }; },
      release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true, post: () => null,
    });
    const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat() {}, speak() {}, llm: null };
    const { report } = await supervisorTick(card, body, ports, new Date('2026-12-18T02:00:00Z'));
    ctx.recorder.event('unreadable-queue', { starts, report });
    if (starts !== 0 || report.kpi !== null) return simWorldFailure(JSON.stringify({ starts, report }), 'Unreadable queue must remain unknown');
    return { ok: true };
  },
}];
