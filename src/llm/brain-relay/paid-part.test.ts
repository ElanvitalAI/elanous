import { expect, test } from 'bun:test';
import type { LLMProvider } from '../types.js';
import { RelayAdmission } from './admission.js';
import { RELAY_OFF, type RelayPolicy } from './policy.js';
import { paidDoor } from './serve.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler } from './server.js';

const seats = 1; // Source: .rules/30-harness/testing-gates.md — synthetic fixture capacity
const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['plain'], perCapsuleMax: seats, backends: {
  plain: { id: 'plain', route: 'plain', payer: 'plain', maxSessions: seats, enabled: true, billing: 'subscription' },
  credit: { id: 'credit', route: 'credit', payer: 'credit', maxSessions: seats, enabled: true, billing: 'credit' },
} };

test('a copy without the paid part refuses paid batches and still relays ordinary turns', async () => {
  const paid = await paidDoor('/not-used', () => policy, null);
  expect(paid.door).toBeUndefined();
  const provider: LLMProvider = { name: 'fixture', defaultModel: 'fixture', available: () => true, async *chat() {},
    async *streamChat() { yield { type: 'text', delta: 'answer' }; yield { type: 'finish', reason: 'stop' }; } };
  const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'key', paid: paid.door,
    spotKey: (bearer) => bearer === 'spot' ? { backends: ['plain', 'credit'] } : null, tailnetPeer: () => 'fixture-peer',
    refOf: (id) => ({ ref: id, provider: 'fixture' }), provider: () => provider, endSession: () => 0, record: () => {} });
  const ask = async (path: string, bearer: string, body: object) => {
    const answer = await relay.handle(new Request(`http://relay${path}`, { method: 'POST', headers: { authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ capsule: 'c', messages: [{ role: 'user', content: 'go' }], ...body }) }));
    return `${answer.status} ${await answer.text()}`;
  };
  expect(await ask(BRAIN_RELAY_PATH, 'key', { backend: 'plain' })).toContain('"delta":"answer"');
  expect(await ask(BRAIN_RELAY_PATH, 'key', { backend: 'credit' })).toContain('paid-batch-required');
  expect(await ask(BRAIN_RELAY_PATH, `ebp_${'a'.repeat(43)}`, { backend: 'credit' })).toStartWith('401');
  expect(await ask(`${BRAIN_RELAY_PATH}/batch/open`, 'spot', { route: 'credit', limit: 1, goals: [{}] })).toContain('paid-batch-invalid');
  paid.close();
});
