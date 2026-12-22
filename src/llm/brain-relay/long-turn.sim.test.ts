// RELAY-LONG-TURN: how long a relayed turn may take is hq_relay.turn_timeout_sec alone. Two other clocks ended it first (12-21~22: none
// of 11,451 finished turns was longer than 296 s): Bun's fetch dropped the silent connection at 360 s, the ACP pool's default at 300 s.
import { expect, test } from 'bun:test';
import type { LLMOpts, LLMProvider } from '../types.js';
import { RelayAdmission } from './admission.js';
import { makeHqRelayProvider } from './client.js';
import { RELAY_OFF, type RelayPolicy } from './policy.js';
import { makeBrainRelayHandler } from './server.js';

test('a relayed turn is bounded by the relay policy alone: no fetch clock on the way, no shorter clock at HQ', async () => {
  const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy'],
    // 출처: 내부 문서 `WORKER-UNIFY` §20-3 — one seat is all one turn needs (not a tuned bound)
    backends: { agy: { id: 'agy', route: 'a', payer: 'agy', maxSessions: 1, enabled: true } } };
  let atHq: LLMOpts | undefined;
  let sent: { timeout?: unknown; signal?: unknown } | undefined;
  const agy = { name: 'acp:agy', defaultModel: 'agy:', available: () => true,
    async *streamChat(_m: unknown, opts: LLMOpts) { atHq = opts; yield { type: 'text', delta: 'done' }; } } as unknown as LLMProvider;
  const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 't', tailnetPeer: () => '100.64.0.7',
    refOf: () => ({ ref: 'agy:sim', provider: 'agy' }), provider: () => agy, endSession: () => 1, record: () => {} });
  const brain = makeHqRelayProvider('agy', {
    url: () => 'http://100.64.0.1:7841', token: () => 't', capsuleBase: () => 'long-turn', log: () => {}, fallback: async () => null,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => { sent = init as typeof sent; return relay.handle(new Request(String(url), init)); }) as typeof fetch,
  });
  let text = '';
  for await (const e of brain.streamChat!([{ role: 'user', content: 'x' }])) if (e.type === 'text') text += e.delta;
  expect(text).toBe('done');
  expect(sent?.timeout).toBe(false);
  expect(sent?.signal).toBeInstanceOf(AbortSignal);
  expect(atHq?.streamTotalTimeoutMs).toBe(policy.turnTimeoutSec * 1000);
});
