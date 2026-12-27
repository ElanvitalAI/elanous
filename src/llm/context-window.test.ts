import { expect, test } from 'bun:test';
import { streamLLMWithTools, type LLMProvider } from '../llm.js';

const provider: LLMProvider = {
  name: 'fixture-context', defaultModel: 'fixture-context', available: () => true,
  async *chat() { yield 'ok'; },
  async *streamChat() {
    yield { type: 'context_window', used: 4200, size: 10000, breakdown: { system: 1200, messages: 3000 } }; // 출처: 내부 문서 `SIMKIT` §4 — synthetic provider report
    yield { type: 'text', delta: 'ok' };
    yield { type: 'finish', reason: 'stop' };
  },
};

test.each([false, true])('context updates cross the real LLM stream with tools=%s', async tools => {
  const seen: unknown[] = [];
  const answer = await streamLLMWithTools([{ role: 'user', content: 'hello' }], {
    onText() {}, dispatchTool: async () => '', onContextWindow: window => seen.push(window),
  }, { provider, ...(tools ? { tools: [{ name: 'unused', description: '', parameters: { type: 'object', properties: {} } }] } : {}) });
  expect(answer).toBe('ok');
  expect(seen).toEqual([{ used: 4200, size: 10000, breakdown: { system: 1200, messages: 3000 } }]); // 출처: 내부 문서 `SIMKIT` §4 — expected provider report
});

test('a report reaches the caller too, and a listener that fails does not end the answer', async () => {
  const seen: unknown[] = [];
  const answer = await streamLLMWithTools([{ role: 'user', content: 'hello' }], {
    onText() {}, dispatchTool: async () => '', onContextWindow: () => { throw new Error('listener'); },
  }, { provider, onContextWindow: window => seen.push(window), tools: [{ name: 'unused', description: '', parameters: { type: 'object', properties: {} } }] });
  expect(answer).toBe('ok');
  expect(seen).toHaveLength(1);
});
