import assert from 'node:assert/strict';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { LLMMessage, LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const TOKEN = 'relay-token-sim-50245';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50245-3',
  title: 'Resuming a parked tool turn on a spilled backend preserves movedWhy in frame and audit',
  async run() {
    const policy: RelayPolicy = {
      ...RELAY_OFF,
      enabled: true,
      order: ['agy', 'codex'],
      queueWaitSec: 0,
      toolResultWaitSec: 5,
      turnTimeoutSec: 5,
      backends: {
        agy: { id: 'agy', route: 'relay.agy', payer: 'agy', maxSessions: 1, enabled: true },
        codex: { id: 'codex', route: 'terra', payer: 'codex', maxSessions: 1, enabled: true },
      },
    };
    const admission = new RelayAdmission(policy, { payerFactor: p => (p === 'agy' ? 0 : 1) });
    const audit: RelayAuditRow[] = [];
    const codex: LLMProvider = {
      name: 'openai-codex',
      defaultModel: 'terra',
      available: () => true,
      async *chat() {},
      async *streamChat(messages: LLMMessage[]): AsyncGenerator<LLMStreamEvent> {
        const last = messages[messages.length - 1];
        const hasToolResult = last && typeof last.content !== 'string' && last.content.some(b => b.type === 'tool_result');
        if (!hasToolResult) {
          yield { type: 'tool_call', id: 't-1', name: 'RunShell', args: { command: 'echo ok' } };
          yield { type: 'finish', reason: 'tool_calls' };
          return;
        }
        yield { type: 'text', delta: 'done' };
        yield { type: 'finish', reason: 'stop' };
      },
    };
    const relay = makeBrainRelayHandler({
      policy: () => policy,
      admission,
      token: () => TOKEN,
      tailnetPeer: () => '100.64.0.7',
      refOf: b => (policy.backends[b] ? { ref: `${b}:sim`, provider: b } : null),
      provider: () => codex,
      endSession: () => 1,
      record: row => audit.push(row),
      next: tried => {
        const id = policy.order.find(x => !tried.some(t => t.id === x));
        return id ? { id, why: 'door order' } : null;
      },
    });

    const post = (messages: unknown[]) => relay.handle(new Request('http://hq/v1/brain/relay', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-park', conversation: 'conv-1', backend: 'agy', messages }),
    }));

    const turn1Text = await (await post([{ role: 'user', content: 'go' }])).text();
    const admitted1 = JSON.parse(turn1Text.split('\n')[0]!).admitted;
    assert.equal(admitted1.backend, 'codex');
    assert.equal(admitted1.asked, 'agy');
    assert.equal(admitted1.why, 'agy payer-at-cap → door order');

    const turn2Text = await (await post([
      { role: 'user', content: 'go' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't-1', name: 'RunShell', input: { command: 'echo ok' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't-1', content: 'ok' }] },
    ])).text();
    const admitted2 = JSON.parse(turn2Text.split('\n')[0]!).admitted;
    assert.equal(admitted2.backend, 'codex');
    assert.equal(admitted2.asked, 'agy');
    assert.equal(admitted2.why, 'agy payer-at-cap → door order', 'turn 2 admitted frame lost why');

    assert.equal(audit.length, 2);
    assert.equal(audit[0]!.why, 'agy payer-at-cap → door order');
    assert.equal(audit[1]!.why, 'agy payer-at-cap → door order', 'turn 2 audit row lost why');
    return { ok: true };
  },
}];
