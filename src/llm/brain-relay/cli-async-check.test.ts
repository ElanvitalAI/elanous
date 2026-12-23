import { expect, test } from 'bun:test';
import { relayTryLoop } from './cli.js';

test('relay waits for an asynchronous mission check and continues the same conversation', async () => {
  const snapshots: string[] = [];
  let checks = 0;
  const provider = { async *streamChat(messages: any[], options?: Record<string, unknown>) {
    snapshots.push(JSON.stringify(messages));
    (options?.onResolvedProvider as (p: string, m: string) => void)('acp:hq', 'test');
    yield { type: 'text' as const, delta: snapshots.length === 1 ? 'red' : 'green' };
  } };
  const result = await relayTryLoop(provider, 'goal', '.', async () => ({ exit: 0, out: '' }), 3, 'same', false, {
    onTurn() {},
    async onText() { return ++checks === 1 ? { prompt: 'C1: red' } : {}; },
  });
  expect(checks).toBe(2);
  expect(snapshots[1]).toContain('C1: red');
  expect(result.answer).toBe('green');
});
