import { expect, mock, test } from 'bun:test';
import * as agent from './agent.js';

const originalAgent = { ...agent };
let replies: Array<{ taskId: string; output: string } | Error> = [];
let requests: unknown[] = [];
mock.module('./agent.js', () => ({ ...originalAgent, dispatchAgent: async (args: unknown) => {
  requests.push(args);
  const reply = replies.shift();
  if (reply instanceof Error) throw reply;
  if (!reply) throw new Error('unexpected extra dispatch');
  return reply;
} }));
const { runWorkTogetherMember } = await import('./work-together-member.js');
// The imported door has captured the test double; release Bun's process-wide module override before other files load.
mock.restore();
const args = { description: 'part', prompt: 'the same request' };

test('empty, repeat stub, refused start and body errors are bounded failures with reasons', async () => {
  for (const [reply, reason] of [
    [{ taskId: 'a', output: '  ' }, 'empty text'],
    [{ taskId: 'dedup', output: 'Use previous answer' }, 'repeated request stub'],
    [{ taskId: 'a', output: 'NOT SPAWNED — no room' }, 'not started'],
    [new Error('broken'), 'body ended in error'],
  ] as const) {
    replies = [reply, reply]; requests = [];
    const result = await runWorkTogetherMember(args, {});
    expect(result.ok).toBe(false); expect(result.why).toContain(reason);
    expect(requests).toEqual([args, args]);
  }
});

test('recovery uses second answer and records the first loss', async () => {
  replies = [new Error('broken'), { taskId: 'a', output: 'completed' }]; requests = [];
  const result = await runWorkTogetherMember(args, {});
  expect(result).toEqual({ ok: true, output: 'completed', why: 'Recovered after body ended in error: broken' });
  expect(requests).toEqual([args, args]);
});

test('ordinary mention of not spawned is not a refusal', async () => {
  replies = [{ taskId: 'a', output: 'The member was not spawned in the earlier example.' }]; requests = [];
  expect((await runWorkTogetherMember(args, {})).ok).toBe(true);
  expect(requests).toHaveLength(1);
});

test('cancellation stops retries', async () => {
  const controller = new AbortController(); controller.abort(); requests = [];
  expect(await runWorkTogetherMember(args, { signal: controller.signal })).toMatchObject({ ok: false, why: 'cancelled before start' });
  expect(requests).toHaveLength(0);
});

test('brain credit refusal is propagated without another dispatch', async () => {
  replies = [new Error('openrouter HTTP 402 key limit exceeded'), { taskId: 'a', output: 'unexpected' }]; requests = [];
  await expect(runWorkTogetherMember(args, {})).rejects.toThrow('402');
  expect(requests).toHaveLength(1);
});
