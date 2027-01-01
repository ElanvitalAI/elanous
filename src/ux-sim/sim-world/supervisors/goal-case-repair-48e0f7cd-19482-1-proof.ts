// Exercise the production relay client and handler with an authenticated, scoped fake spot.
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { makeHqRelayProvider, RelayFailure, _resetRelayClientForTest } from '../../../llm/brain-relay/client.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function scopedRefusal() {
  const token = 'esk_sim_private_token', content = 'private prompt for the relay';
  const policy = { ...RELAY_OFF, enabled: true, order: ['claude', 'codex'], backends: Object.fromEntries(['claude', 'codex'].map(id => [id, { id, route: id, payer: id, maxSessions: 1, enabled: true }])) };
  const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => null,
    spotKey: (bearer, peer) => bearer === token && peer === '100.64.0.7' ? { backends: ['claude'] } : null,
    tailnetPeer: () => '100.64.0.7', refOf: () => null, provider: () => { throw new Error('unexpected provider'); },
    endSession: () => 0, record: () => {} });
  let calls = 0, status = 0, response = '';
  const fetchRelay = (async (input: string | URL | Request, init?: RequestInit) => {
    calls++;
    const res = await relay.handle(new Request(input, init));
    status = res.status;
    response = await res.clone().text();
    return res;
  }) as typeof fetch;
  _resetRelayClientForTest();
  const client = makeHqRelayProvider('codex', { url: () => 'http://relay.invalid', token: () => token, capsuleBase: () => 'spot-a', fetch: fetchRelay, fallback: async () => null, log: () => {} });
  let failure: unknown;
  try { for await (const _ of client.streamChat!([{ role: 'user', content }])) { /* no response expected */ } } catch (e) { failure = e; }
  return { failure, calls, status, response, token, content };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-48E0F7CD-19482-1-PROOF', title: 'A scoped spot refusal names the permitted backends',
  async run(ctx) {
    const { failure, calls, status, response, token, content } = await scopedRefusal();
    const message = failure instanceof Error ? failure.message : '';
    const problems: string[] = [];
    if (!message.includes('requested backend: codex')) problems.push('requested backend missing');
    if (!message.includes('allowed backends: claude')) problems.push('allowed scope missing');
    if (!(failure instanceof RelayFailure) || failure.code !== 'spot-scope' || failure.retryable !== false || failure.status !== 403 || status !== 403 || calls !== 1) problems.push('refusal status or retry behavior changed');
    if (response.includes(token) || response.includes(content) || message.includes(token) || message.includes(content)) problems.push('refusal leaked credentials or request content');
    ctx.recorder.event('spot-scope-refusal', { status, calls, code: failure instanceof RelayFailure ? failure.code : 'missing', problems });
    return problems.length ? simWorldFailure(problems.join('; ')) : { ok: true };
  },
}];
