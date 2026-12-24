import { expect, test } from 'bun:test';
import { makeHqRelayProvider, _resetRelayClientForTest } from './client.js';

test('a cut answer is buffered and waits for the relay', async () => {
  _resetRelayClientForTest();
  let now = 0, calls = 0;
  const relay = makeHqRelayProvider('test', { url: () => 'http://relay.test', token: () => 'test', capsuleBase: () => 'body',
    now: () => now, sleep: async ms => { now += ms; }, restartPollMs: 1000, restartWaitMs: 5000,
    fallback: async () => null, log: () => {}, fetch: (async () => {
      calls++;
      const frames = now < 3000 ? [{ event: { type: 'text', delta: 'partial' } }] : [{ event: { type: 'text', delta: 'complete' } }, { done: {} }];
      return new Response(frames.map(f => JSON.stringify(f)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
    }) as unknown as typeof fetch });
  let text = '';
  for await (const e of relay.streamChat!([{ role: 'user', content: 'go' }], { sessionId: 'one' })) if (e.type === 'text') text += e.delta;
  expect(text).toBe('complete');
  expect(now).toBe(3000);
});
