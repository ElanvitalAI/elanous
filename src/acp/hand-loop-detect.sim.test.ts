import { expect, test } from 'bun:test';
import { AGY_ACP_HAND_SPEC, runAcpHandTurn } from './acp-hand-runner.js';

test('ACP hand events stop the looping child and retain a terminal receipt', async () => {
  const events: string[] = [];
  let cancelled = 0;
  let stopped = 0;
  const result = await runAcpHandTurn({
    spec: AGY_ACP_HAND_SPEC, cwd: '/tmp', prompt: 'work',
    emit: (kind) => events.push(kind),
    createAgent: () => ({
      start: async () => {}, newSession: async () => 'session-1', selectSessionModel: async () => null,
      cancel: async () => { cancelled++; }, stop: async () => { stopped++; },
      prompt: async (_sid, _content, update) => {
        for (let i = 0; i < 5; i++) update({ sessionUpdate: 'tool_call', toolCallId: `call-${i}`, title: 'Read', rawInput: { path: 'same.txt' } });
        return await new Promise<never>(() => {});
      },
    }),
  });
  expect(result.ok).toBe(false);
  expect(result.failure?.message).toBe('ACP hand loop detected: tool');
  expect(cancelled).toBe(1);
  expect(stopped).toBe(1);
  expect(events.filter((x) => x === 'loop.detected')).toHaveLength(1);
  expect(events.filter((x) => x === 'turn.terminal')).toHaveLength(1);
});

test('aborting an active ACP hand stops its process and closes the turn', async () => {
  const controller = new AbortController();
  const events: string[] = [];
  let stopped = 0;
  const result = await runAcpHandTurn({
    spec: AGY_ACP_HAND_SPEC, cwd: '/tmp', prompt: 'work', signal: controller.signal,
    emit: (kind) => events.push(kind),
    createAgent: () => ({
      start: async () => {}, newSession: async () => 'session-1', selectSessionModel: async () => null,
      cancel: async () => {}, stop: async () => { stopped++; },
      prompt: () => {
        controller.abort(new Error('Fleet job stopped'));
        return new Promise<never>(() => {});
      },
    }),
  });
  expect(result.ok).toBe(false);
  expect(result.failure?.message).toBe('Fleet job stopped');
  expect(stopped).toBe(1);
  expect(events).toEqual(['session.updated', 'turn.started', 'turn.terminal']);
});
