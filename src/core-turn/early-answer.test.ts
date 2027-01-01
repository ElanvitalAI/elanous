// CHAT-ANSWER-STARTS-EARLY: an answer that may be thrown away begins only on a road where that costs the person nothing more.
import { afterEach, expect, test } from 'bun:test';
import { LocalProvider, streamLLMWithTools, type LLMOpts, type LLMProvider } from '../llm.js';
import { noteCodexBillingDecision } from '../oauth/codex-billing-route.js';
import { beginEarlyAnswer, flatRoad } from './early-answer.js';
import type { CoreTurnContext } from './types.js';

afterEach(() => noteCodexBillingDecision(undefined));

/** The real request loop on a road of that name, held as in a chat; `sent` = requests that left. */
async function held(name: string, o: { billing?: string; provider?: LLMProvider; second?: string; show?: boolean } = {}) {
  let sent = 0;
  const provider = o.provider ?? { name, defaultModel: 'a-model', available: () => true,
    async *streamChat(_messages: unknown, opts?: LLMOpts) { opts?.beforeRequest?.(o.second ?? name, 'a-model'); sent += 1; yield { type: 'text', delta: 'Hello' } as never; } } as LLMProvider;
  const ctx = { sessionId: 'early', messages: [], userText: 'Hi', tools: [], signal: new AbortController().signal, callbacks: {}, dispatchTool: async () => '' } as unknown as CoreTurnContext;
  let ended = 'answered';
  const early = beginEarlyAnswer(ctx, streamLLMWithTools, async (turn, stream) => {
    try {
      const finalText = await stream([{ role: 'user', content: 'Hi' }], { onText: () => {}, dispatchTool: turn.dispatchTool } as never, { initialProvider: provider, signal: turn.signal } as never);
      return { finalText, stopReason: 'end_turn' } as never;
    } catch (error) { ended = String((error as Error).message); return { finalText: '', stopReason: 'error' } as never; }
  }, Date.now, (road, model) => o.billing === undefined ? flatRoad(road, model) : flatRoad(road, model, () => o.billing!));
  if (o.show) early.show();
  for (let i = 0; i < 200 && sent === 0 && ended === 'answered'; i += 1) await new Promise(resolve => setTimeout(resolve, 10)); // wait-reason: the real loop loads its parts first
  return { sent, usable: early.show(), ended };
}

test('a subscription or an own machine: it begins at once', async () => {
  expect(await held('openai-codex', { billing: 'subscription' })).toMatchObject({ sent: 1, usable: true });
  expect(await held('grok', { billing: 'subscription' })).toMatchObject({ sent: 1, usable: true });
  expect(await held('local', { billing: 'local' })).toMatchObject({ sent: 1, usable: true });
});

// A class code and member credits answer on the road «openrouter» with a lent key, or on HQ's proxy.
for (const road of ['openai', 'anthropic', 'gemini', 'openrouter', 'opengateway', 'timelyrouter', 'bedrock', 'hq-proxy', 'acp:hq', 'a-road-nobody-knows'])
  test(`${road}: nothing leaves before the decision, whatever its billing says`, async () => {
    expect(await held(road, { billing: 'subscription' })).toMatchObject({ sent: 0, usable: false });
  });

test('a named road that is not flat at this moment does not begin', async () => {
  for (const billing of ['api', 'credit', 'unknown']) expect(await held('openai-codex', { billing })).toMatchObject({ sent: 0, usable: false });
  noteCodexBillingDecision('credits-allowed');
  expect(flatRoad('openai-codex', 'a-model')).toBe(false);
});

test('the provider itself finds out that another address answers: nothing leaves', async () => {
  expect(await held('openai-codex', { billing: 'subscription', second: 'openai-codex:other-address' })).toMatchObject({ sent: 0, usable: false });
  const asked: string[] = [], fetchBefore = globalThis.fetch, urlBefore = process.env.LOCAL_LLM_URL;
  process.env.LOCAL_LLM_URL = 'https://models.example.com/v1';
  globalThis.fetch = (async (url: unknown) => { asked.push(String(url)); throw new Error('no network here'); }) as never;
  try {
    expect((await held('local', { billing: 'local', provider: LocalProvider })).usable).toBe(false);
    expect(asked).toEqual([]);
  } finally { globalThis.fetch = fetchBefore; if (urlBefore === undefined) delete process.env.LOCAL_LLM_URL; else process.env.LOCAL_LLM_URL = urlBefore; }
});

test('once the decision is there, a paid road answers as always', async () => {
  expect(await held('openrouter', { billing: 'api', show: true })).toMatchObject({ sent: 1, usable: true });
});
