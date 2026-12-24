// TC-MAIL-483778: exercise the real voice turn with only the brain and devices faked.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { voiceAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-483778', title: 'DSP retries a timed-out action reply',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'dsp-action'); mkdirSync(root, { recursive: true });
    const card = loadCard('dsp'); const memory = fileAgentMemory(root, card.id, card.supervisor);
    const now = new Date('2026-12-23T12:00:00Z');
    const state = memory.readState(); state.acted['assign:CELL@HAND-11'] = '2026-12-23T11:59:00.000Z'; memory.writeState(state);
    const policy = loadIncidentPolicy().policy; if (!policy) return simWorldFailure('policy', 'incident policy unavailable');
    const io = { stateRoot: root, policy }; let calls = 0;
    const ports: AgentPorts = { memory, incidents: io, post: () => null, beat: () => {}, holdOn: () => null,
      llm: { async complete() { if (++calls === 1) throw new Error('Antigravity did not finish the answer within 21 seconds.'); return { model: 'sim', text: '{"reply":"Reply processed.","actions":[]}' }; } } };
    const body = { actions: {}, observe: async () => { throw new Error('offline'); } } as unknown as AgentBody;
    const result = await voiceAgent({ card, body, ports, now, situation: '', primer: '' }, { id: 482669, channel: 'mail', from: 'HAND-11', body: 'Action reply', thread: 'mail', at: now.toISOString() });
    if (calls !== 2 || result.folded || !result.reply.includes('Reply processed.')) return simWorldFailure('retry', `calls=${calls} folded=${result.folded} reply=${result.reply}`);
    if (result.escalated || readIncidents(io).some(i => i.key === 'voice-action-folded:dsp')) return simWorldFailure('ownership', 'successful retry escalated or raised a folded incident');
    ctx.recorder.event('dsp-action-retry', { calls, folded: result.folded });
    return { ok: true };
  },
}];
