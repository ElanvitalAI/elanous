// TC-MAIL-482755 partial evidence: a transient timeout must not discard an action answer.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { tickAgent, voiceAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-482755', title: 'DSP retries an action answer after a transient timeout',
  async run(ctx) {
    const root = join(ctx.universeRoot, `mail-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const card = loadCard('dsp');
    let hints = 0; let calls = 0;
    const outside: DspDeps = {
      readHands: () => [{ seat: 'HAND-11', state: 'idle', since: Date.parse('2026-12-23T15:00:00Z') }],
      readCells: () => ({ version: '0.4.27', cells: [{ id: 'SIM-1', title: 'work', status: 'yellow', priority: 'P1', paths: [] }] }),
      readHints: () => ({}), hint: () => { hints++; }, unhint: () => false,
      modelFor: () => ({ line: 'model: medium', tier: 'medium' }), post: () => 1, wake: () => 'woken',
    };
    const body = createBody({ stateRoot: root, card }, outside);
    const ports: AgentPorts = { memory: fileAgentMemory(root, 'dsp', 'OP'), beat: () => {}, post: () => 1,
      llm: { async complete() {
        if (++calls === 1) throw new Error('Antigravity did not finish the answer within 21 seconds.');
        return { model: 'recovered', text: '{"reply":"I will handle the request.","actions":[]}' };
      } } };
    const now = new Date('2026-12-23T16:03:00Z');
    await tickAgent(card, body, ports, now);
    if (hints !== 1) return { ok: false, reason: 'assignment', diff: `expected one hint, got ${hints}` };
    const result = await voiceAgent({ card, body, ports, now }, { id: 482669, from: 'HAND-11', channel: 'mail', body: 'Please handle my action reply', at: now.toISOString() });
    if (result.folded || !result.reply.includes('I will handle the request.') || calls !== 2)
      return { ok: false, reason: 'timeout-retry', diff: `folded=${result.folded} calls=${calls} reply=${result.reply}` };
    ctx.recorder.event('action-reply-retried', { calls });
    return { ok: true };
  },
}];
