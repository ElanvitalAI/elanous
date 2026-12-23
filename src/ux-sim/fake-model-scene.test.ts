import { expect, test } from 'bun:test';
import { testFakeLlmDefaultSelected, testFakeLlmProvider, withFakeModelScene, type FakeModelScene } from './fake-llm.js';
import type { LLMMessage } from '../llm/types.js';

const messages: LLMMessage[] = [{ role: 'user', content: 'fixture' }];
const tools = [{ name: 'Write', description: 'fixture', parameters: { type: 'object' as const, properties: {} } }];

test('data-only fake scenes isolate concurrent turns and restore the default after cancellation', async () => {
  const make = (delta: string): FakeModelScene => ({ ordinaryTool: 'Write', provisionalTimeoutMs: 3_000, requests: [], steps: [{ type: 'text', delta }] });
  const first = make('first');
  const second = make('second');
  const before = testFakeLlmDefaultSelected();
  const [a, b] = await Promise.all([first, second].map(scene => withFakeModelScene(scene, async () => {
    await Promise.resolve();
    expect(testFakeLlmDefaultSelected()).toBe(true);
    return Array.fromAsync(testFakeLlmProvider.streamChat!(messages, { tools }));
  })));
  expect(a).toEqual([{ type: 'text', delta: 'first' }]);
  expect(b).toEqual([{ type: 'text', delta: 'second' }]);
  expect(first.requests).toHaveLength(1);
  expect(second.requests).toHaveLength(1);
  const controller = new AbortController();
  const cancelled = withFakeModelScene(first, async () => Array.fromAsync(testFakeLlmProvider.streamChat!(messages, { tools: [], signal: controller.signal })));
  controller.abort();
  expect(await cancelled).toEqual([]);
  expect(testFakeLlmDefaultSelected()).toBe(before);
  await expect(withFakeModelScene(first, async () => Array.fromAsync(testFakeLlmProvider.streamChat!(messages, { tools: [] })))).rejects.toThrow('requires an abort signal');
  const timedOut = { ...first, provisionalTimeoutMs: 0 };
  await expect(withFakeModelScene(timedOut, async () => Array.fromAsync(testFakeLlmProvider.streamChat!(messages, { tools: [], signal: new AbortController().signal })))).rejects.toThrow('timed out');
  const noTimeout = { ordinaryTool: 'Write', requests: [], steps: [] };
  await expect(withFakeModelScene(noTimeout, async () => Array.fromAsync(testFakeLlmProvider.streamChat!(messages, { tools: [], signal: new AbortController().signal })))).rejects.toThrow('requires a timeout');
});

test('result interpolation requires an actual string tool result', async () => {
  const scene: FakeModelScene = { ordinaryTool: 'Write', provisionalTimeoutMs: 3_000, requests: [], resultInterpolation: { step: 0, field: 'content', marker: '{{result}}' },
    steps: [{ type: 'tool_call', id: 'write', name: 'Write', args: { content: 'read: {{result}}' } }] };
  const run = (content: string) => withFakeModelScene(scene, () => Array.fromAsync(testFakeLlmProvider.streamChat!(
    [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read', content }] }], { tools },
  )));
  expect(await run('{"content":"observed"}')).toEqual([{ type: 'tool_call', id: 'write', name: 'Write', args: { content: 'read: observed' } }]);
  await expect(run('{}')).rejects.toThrow('invalid tool result interpolation');
  await expect(run('broken')).rejects.toThrow();
});
