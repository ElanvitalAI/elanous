import { expect, test } from 'bun:test';
import { streamLLMWithTools, type LLMProvider } from './llm.js';
import { clearPendingUserInput, drainPendingInterjections, enqueuePendingUserInput } from './session/pending-input.js';

const tools = [{ name: 'Read', description: 'Read', parameters: { type: 'object' as const } }];

test('a mid-turn stop routes prior words to a tool-free answer without another read', async () => {
  const sid = 'stop-summary-test';
  const requests: Array<{ history: string; tools: number }> = [];
  let calls = 0;
  const provider: LLMProvider = { name: 'stop-summary-test', defaultModel: 'test', available: () => true,
    async *chat() { yield 'unused'; }, async *streamChat(messages, opts) {
      requests.push({ history: JSON.stringify(messages), tools: opts?.tools?.length ?? 0 });
      if (requests.length === 1) yield { type: 'tool_call', id: 'read-1', name: 'Read', args: {} };
      else yield { type: 'text', delta: 'A is cheaper. B was not examined.' };
    } };
  try {
    const answer = await streamLLMWithTools([{ role: 'user', content: 'Compare A and B' }, { role: 'assistant', content: 'A is cheaper. B was not examined.' }], {
      onText() {}, async dispatchTool() { calls++; enqueuePendingUserInput(sid, '여기까지로 정리해 줘'); return 'No additional finding.'; },
    }, { provider, tools, drainPendingUserInput: () => drainPendingInterjections(sid) });
    expect(calls).toBe(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.tools).toBe(0);
    expect(requests[1]!.history).toContain('A is cheaper. B was not examined.');
    expect(requests[1]!.history).toContain('Explicitly name what was not examined');
    expect(answer).toBe('A is cheaper. B was not examined.');
  } finally { clearPendingUserInput(sid); }
});

test('a new stop turn refuses tool calls even from a provider that ignores the empty catalog', async () => {
  let calls = 0; let offered = -1;
  const provider: LLMProvider = { name: 'stop-rogue', defaultModel: 'test', available: () => true, async *chat() { yield 'unused'; },
    async *streamChat(_messages, opts) { offered = opts?.tools?.length ?? 0; yield { type: 'tool_call', id: 'rogue', name: 'Read', args: {} }; } };
  const answer = await streamLLMWithTools([{ role: 'assistant', content: 'Only A was checked.' }, { role: 'user', content: '여기까지로 정리해 줘' }],
    { onText() {}, async dispatchTool() { calls++; return ''; } }, { provider, tools });
  expect(offered).toBe(0); expect(calls).toBe(0);
  expect(answer).toBe('Unable to produce a summary without further investigation. What was not examined remains unverified.');
});
