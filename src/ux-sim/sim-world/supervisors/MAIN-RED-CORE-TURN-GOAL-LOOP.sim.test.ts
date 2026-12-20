import { expect, test } from 'bun:test';
import { runGoalLoop } from '../../../core-turn/run-goal-loop.js';

test('a rejected update_goal breaks the streak of consecutive blocked turns', async () => {
  const BLOCKED_ATTEMPTS = 2; // Minimum accepted by validGoalWait.
  const blocked = {
    status: 'blocked', evidence: 'Build failed twice', attempts: BLOCKED_ATTEMPTS, nextCheck: 'After source changes',
  };
  const rejected = { status: 'blocked', evidence: 'Build failed' };
  const turns = [blocked, blocked, rejected, blocked, blocked, blocked];
  let index = 0;
  const result = await runGoalLoop({
    sessionId: 'blocked-streak',
    messages: [{ role: 'user', content: 'Build the project' }],
    tools: [],
    dispatchTool: async () => { throw new Error('update_goal escaped the loop'); },
    signal: new AbortController().signal,
  }, {
    controlSpaceId: null,
    intentStallProvider: null,
    maxIterations: turns.length,
    attachLifecycleBridge: () => () => {},
    startLivenessHeartbeat: () => () => {},
    runTurn: async (ctx) => {
      const input = turns[index++];
      const id = String(index);
      const response = await ctx.dispatchTool('update_goal', input);
      if (input === rejected) expect(response).toMatchObject({ error: expect.stringContaining('attempts') });
      else expect(response).toEqual({ ok: true, recorded: 'blocked' });
      ctx.callbacks?.onTurnComplete?.([{
        role: 'assistant', content: [{ type: 'tool_use', name: 'update_goal', id, input }],
      }]);
      return { stopReason: 'end_turn', finalText: 'Build blocked' };
    },
  });
  expect(result.stopReason).toBe('no_progress');
  expect(result.iterations).toBe(turns.length);
  expect(result.goalComplete).toBe(false);
});
