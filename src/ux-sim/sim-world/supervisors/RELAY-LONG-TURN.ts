import type { LLMOpts, LLMProvider } from '../../../llm/types.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(value) });

async function run(): Promise<SimWorldScenarioOutcome> {
  const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy'], backends: {
    agy: { id: 'agy', route: 'a', payer: 'agy', maxSessions: 1, enabled: true },
  } };
  let clock = 0;
  let options: LLMOpts | undefined;
  let sent: (RequestInit & { timeout?: unknown }) | undefined;
  const rows: RelayAuditRow[] = [];
  const provider = { name: 'acp:agy', defaultModel: 'agy:', available: () => true,
    async *streamChat(_messages: unknown, opts: LLMOpts) {
      options = opts;
      clock += 361_000; // Synthetic elapsed time, not a real six-minute wait.
      yield { type: 'text', delta: 'done' };
    },
  } as unknown as LLMProvider;
  const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'sim-token',
    tailnetPeer: () => 'sim-peer', refOf: () => ({ ref: 'agy:sim', provider: 'agy' }), provider: () => provider,
    endSession: () => 1, record: row => rows.push(row), now: () => clock });
  const brain = makeHqRelayProvider('agy', { url: () => 'http://127.0.0.1', token: () => 'sim-token', capsuleBase: () => 'long-turn',
    log: () => {}, fallback: async () => null, now: () => clock,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => { sent = init; return relay.handle(new Request(String(url), init)); }) as typeof fetch });
  let text = '';
  for await (const event of brain.streamChat!([{ role: 'user', content: 'Complete the turn.' }])) if (event.type === 'text') text += event.delta;
  if (text !== 'done' || rows.length !== 1 || rows[0]?.outcome !== 'ok' || rows[0].ms <= 360_000 || rows.some(row => row.code === 'capsule-gone')) return fail('long-turn-audit', { text, rows });
  if (sent?.timeout !== false || !(sent.signal instanceof AbortSignal) || options?.streamTotalTimeoutMs !== policy.turnTimeoutSec * 1000 || policy.turnTimeoutSec <= 360) return fail('independent-clocks', { sentTimeout: sent?.timeout, upstreamTimeout: options?.streamTotalTimeoutMs, policy: policy.turnTimeoutSec });

  // A pinned review cannot silently change provider when admission refuses the requested backend.
  const off: RelayPolicy = { ...policy, enabled: false };
  const refused = makeBrainRelayHandler({ policy: () => off, admission: new RelayAdmission(off), token: () => 'sim-token',
    tailnetPeer: () => 'sim-peer', refOf: () => ({ ref: 'agy:sim', provider: 'agy' }), provider: () => provider,
    endSession: () => 1, record: row => rows.push(row), now: () => clock });
  let fallbackCalled = false;
  const pinned = makeHqRelayProvider('agy', { url: () => 'http://127.0.0.1', token: () => 'sim-token', capsuleBase: () => 'review:edge',
    log: () => {}, fallback: async () => { fallbackCalled = true; return null; },
    fetch: (async (url: string | URL | Request, init?: RequestInit) => refused.handle(new Request(String(url), init))) as typeof fetch });
  let error: unknown;
  try { for await (const _ of pinned.streamChat!([{ role: 'user', content: 'Review this.' }])) { /* consume */ } } catch (e) { error = e; }
  if (!error || fallbackCalled || rows.at(-1)?.outcome !== 'refused') return fail('pinned-refusal', { error: String(error), fallbackCalled, rows });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'RELAY-LONG-TURN', title: 'A long relay turn uses the policy clock and a pinned refusal stays pinned', run }];
