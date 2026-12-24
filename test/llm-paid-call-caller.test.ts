import { afterEach, beforeEach, expect, test } from 'bun:test';
import { getProviderForConfig, streamLLM, streamLLMWithTools } from '../src/llm';
import { agentVoiceLlm, parseLoopVoice, resetExhaustedVoiceProviders } from '../src/loop-agent/role-llm.js';
import { setLlmCallOutcomeWriterForTesting } from '../src/session-runtime/retry-api.js';
import { createFakeFetchDevice, type FakeFetchDevice } from '../src/ux-sim/fake-fetch.js';
import { getUserConfig } from '../src/user-config';

const MODEL = 'openrouter/openai/gpt-6-luna';
let device: FakeFetchDevice;
let rows: Array<{ by?: string; why?: string; model?: string }>;
beforeEach(() => {
  rows = [];
  setLlmCallOutcomeWriterForTesting(row => { rows.push(row); });
  device = createFakeFetchDevice([{ url: '/api/v1/chat/completions', method: 'POST', response: () =>
    new Response('data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }) }]);
});
afterEach(() => { device.restore(); setLlmCallOutcomeWriterForTesting(undefined); });
const paid = () => {
  const base = getUserConfig();
  return getProviderForConfig({ ...base, llm: { ...base.llm, provider: 'openrouter', model: MODEL, apiKey: 'sk-or-test', baseUrl: undefined } } as never);
};

test('streamLLM: the row of a paid call names its site, model and what the caller passed over', async () => {
  await streamLLM([{ role: 'user', content: 'go' }], () => {}, { provider: paid(), model: MODEL, usageSite: 'loop-agent:x', llmCallPassedOver: 'codex/terra: skip window full' });
  expect(rows[0]).toMatchObject({ by: 'loop-agent:x', why: 'codex/terra: skip window full', model: 'openai/gpt-6-luna' });
});

test('streamLLMWithTools: a provider left before this call is in the reason', async () => {
  await streamLLMWithTools([{ role: 'user', content: 'go' }], { onText() {}, dispatchTool: async () => 'ok' },
    { provider: paid(), model: MODEL, usageSite: 'hand', skipProviders: ['openai-codex'] });
  expect(rows[0]!.by).toBe('hand');
  expect(rows[0]!.why).toContain('openai-codex: left before this call');
});

test('a loop agent whose subscription failed: the real sender records the agent and the kind of failure, not its text', async () => {
  resetExhaustedVoiceProviders();
  const policy = parseLoopVoice({ grades: { g: ['route:sub', 'route:paid'] } });
  const { llm } = agentVoiceLlm({ id: 'sim-voice', voice: { role: 'coordinator', model: 'g' } }, { site: 'loop-agent:sim-voice' }, {
    resolve: () => null,
    provider: name => (name === 'openrouter' ? paid() : { name }),
    stream: async (messages, o) => {
      if ((o.provider as { name: string }).name === 'agy') throw new Error('quota exceeded for person@sim.test');
      return streamLLM(messages as never, () => {}, o as never);
    },
  }, policy, { sub: { provider: 'agy', model: 'm-agy' }, paid: { provider: 'openrouter', model: MODEL } }, { sample: () => ({ levels: {}, at: null }) as never });
  await llm!.complete('sys', 'mail');
  expect(rows[0]).toMatchObject({ by: 'loop-agent:sim-voice', why: 'agy/m-agy: failed (quota-exceeded)' });
  expect(JSON.stringify(rows)).not.toContain('person@');
});
