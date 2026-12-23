// SILENT-TURN-CLOCKS: the HQ relay sends a turn whole when it ends. The 45 s token-gap watchdog read that silence as a hang and cut 27
// relayed answers at exactly 45 s (12-21~22). The relay client ends a turn at the relay policy's limit and moves on; the outer watch only
// outlasts it. A direct call, and the direct brain a relayed call falls back to, keep the 45 s.
import { expect, spyOn, test } from 'bun:test';
import { HQ_RELAY_PROVIDER_NAME, makeHqRelayProvider, relayTurnTimeoutMs } from './llm/brain-relay/client.js';
import { STREAM_IDLE_TIMEOUT_MS, streamLLM, streamLLMWithTools, type LLMProvider, type LLMStreamEvent } from './llm.js';

const messages = [{ role: 'user' as const, content: 'review' }];
const answering = (name: string): LLMProvider => ({
  name, defaultModel: 'gpt-4o-mini', available: () => true,
  async *streamChat(): AsyncGenerator<LLMStreamEvent, void, unknown> { yield { type: 'text', delta: 'done' }; },
  async *chat() {},
});

/** The clocks a call arms while it waits for the first event. */
async function clocks(call: () => Promise<unknown>): Promise<number[]> {
  const real = globalThis.setTimeout;
  const armed: number[] = [];
  const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => { armed.push(ms ?? 0); return real(fn, ms); }) as typeof setTimeout);
  try { await call(); } finally { spy.mockRestore(); }
  return armed.filter(ms => ms > STREAM_IDLE_TIMEOUT_MS / 2);
}
const oneShot = (name: string) => () => streamLLM(messages, () => {}, { provider: answering(name) });
// at least one tool: without tools the loop hands the call to streamLLM
const tools = [{ name: 'Read', description: 'read a file', input_schema: { type: 'object' as const, properties: {} } }];
const toolLoop = (name: string) => () => streamLLMWithTools(messages, { onText: () => {}, dispatchTool: async () => '' } as never, { provider: answering(name), tools } as never);

test('the watch on a relayed call outlasts the turn the relay policy allows, one-shot and in the tool loop', async () => {
  for (const call of [oneShot, toolLoop]) {
    const armed = await clocks(call(HQ_RELAY_PROVIDER_NAME));
    expect(armed).not.toEqual([]);
    for (const ms of armed) expect(ms).toBeGreaterThan(relayTurnTimeoutMs() + STREAM_IDLE_TIMEOUT_MS / 2);
  }
});

test('a direct call keeps the short watchdog that catches a dead stream', async () => {
  for (const call of [oneShot, toolLoop]) {
    const armed = await clocks(call('probe-provider'));
    expect(armed).not.toEqual([]);
    for (const ms of armed) expect(ms).toBeLessThanOrEqual(STREAM_IDLE_TIMEOUT_MS);
  }
});

/** Minutes pass as milliseconds: every clock longer than a token gap runs a thousand times faster. */
async function hurried<T>(run: () => Promise<T>): Promise<T> {
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms = 0) => real(fn, ms > STREAM_IDLE_TIMEOUT_MS / 2 ? ms / 1000 : ms)) as typeof setTimeout);
  try { return await run(); } finally { spy.mockRestore(); }
}
const relay = (fetchImpl: () => Promise<Response>, brain: LLMProvider) => makeHqRelayProvider('agy', {
  url: () => 'http://100.64.0.1:7841', token: () => 't', capsuleBase: () => 'silent-turn', log: () => {}, mayPay: () => true,
  fetch: ((_url: unknown, init?: RequestInit) => Promise.race([fetchImpl(), new Promise<Response>((_ok, no) => init?.signal?.addEventListener('abort', () => no(new Error('aborted'))))])) as typeof fetch,
  fallback: async () => ({ provider: brain, model: 'gpt-4o-mini' }),
});
const silent: LLMProvider = { ...answering('probe-provider'), streamChat: () => (async function* () { await new Promise<void>(() => {}); })() as AsyncGenerator<LLMStreamEvent, void, unknown> };

test('a relay that never answers is given up at its own limit and the fallback brain answers', async () => {
  const provider = relay(() => new Promise<Response>(() => {}), answering('probe-provider'));
  expect(await hurried(() => streamLLM(messages, () => {}, { provider, model: 'gpt-4o-mini' }))).toBe('done');
});

test('a fallback brain that goes silent after the relay refused is caught by the short watchdog', async () => {
  const provider = relay(async () => Response.json({ error: { code: 'disabled' } }, { status: 503 }), silent);
  const started = Date.now();
  await expect(hurried(() => streamLLM(messages, () => {}, { provider, model: 'gpt-4o-mini' }))).rejects.toMatchObject({ name: 'StreamIdleTimeoutError', message: expect.stringContaining(`${STREAM_IDLE_TIMEOUT_MS}ms`) });
  expect(Date.now() - started).toBeLessThan(relayTurnTimeoutMs() / 1000);
});
