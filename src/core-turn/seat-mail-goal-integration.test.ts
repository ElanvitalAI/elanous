import { describe, expect, spyOn, test } from 'bun:test';
import { debug } from '../debug/log.js';
import { runGoalLoop } from './run-goal-loop.js';
import type { CoreTurnContext, CoreTurnResult } from './types.js';
import type { LLMMessage } from '../llm.js';

const SINGLE_TURN = 1;
const INSUFFICIENT_ATTEMPTS = 1;
const REQUIRED_ATTEMPTS = 2;

async function exercise(input: Record<string, unknown>, askHuman = false) {
  let response: unknown;
  let leaked = false;
  const ctx = {
    sessionId: 'seat-mail-goal-integration',
    messages: [{ role: 'user', content: 'Process the mail.' }],
    tools: [],
    dispatchTool: async () => { leaked = true; return {}; },
    signal: new AbortController().signal,
  } as CoreTurnContext;
  const result = await runGoalLoop(ctx, {
    maxIterations: SINGLE_TURN,
    changedFiles: () => [],
    controlSpaceId: null,
    intentStallProvider: null,
    attachLifecycleBridge: () => () => {},
    startLivenessHeartbeat: () => () => {},
    runTurn: async (turnCtx) => {
      if (askHuman) await turnCtx.dispatchTool('AskUserQuestion', {}, { callId: 'q1' } as never);
      response = await turnCtx.dispatchTool('update_goal', input, { callId: 'g1' } as never);
      const message: LLMMessage = { role: 'assistant', content: [{ type: 'tool_use', id: 'g1', name: 'update_goal', input }] };
      turnCtx.callbacks?.onTurnComplete?.([message]);
      return { stopReason: 'end_turn', finalText: 'status' } satisfies CoreTurnResult;
    },
  });
  return { response, result, leaked };
}

describe('update_goal integration', () => {
  test('seat.turn-outcome records an actual AskUserQuestion dispatch', async () => {
    const log = spyOn(debug, 'log');
    try {
      await exercise({ status: 'complete', evidence: 'done' }, true);
      expect(log.mock.calls.some((call) => call[0] === 'seat' && call[1] === 'turn-outcome'
        && (call[2] as { askedHuman?: boolean }).askedHuman === true)).toBe(true);
    } finally { log.mockRestore(); }
  });
  test('seat.turn-outcome records a valid attempted hold', async () => {
    const log = spyOn(debug, 'log');
    try {
      await exercise({ status: 'waiting', attempts: REQUIRED_ATTEMPTS, nextCheck: 'tomorrow' });
      expect(log.mock.calls.some((call) => call[0] === 'seat' && call[1] === 'turn-outcome'
        && (call[2] as { askedHuman?: boolean; holdWithoutAttempt?: boolean }).askedHuman === false
        && (call[2] as { holdWithoutAttempt?: boolean }).holdWithoutAttempt === false)).toBe(true);
    } finally { log.mockRestore(); }
  });
  test('seat.turn-outcome records a rejected hold without enough attempts', async () => {
    const log = spyOn(debug, 'log');
    try {
      await exercise({ status: 'blocked', attempts: INSUFFICIENT_ATTEMPTS, nextCheck: 'tomorrow' });
      expect(log.mock.calls.some((call) => call[0] === 'seat' && call[1] === 'turn-outcome'
        && (call[2] as { holdWithoutAttempt?: boolean }).holdWithoutAttempt === true)).toBe(true);
    } finally { log.mockRestore(); }
  });
  for (const status of ['waiting', 'blocked']) {
    test(`${status}: rejected declaration cannot terminate through the transcript`, async () => {
      const r = await exercise({ status, attempts: INSUFFICIENT_ATTEMPTS, nextCheck: 'tomorrow' });
      expect(r.response).toMatchObject({ error: expect.stringContaining('attempts') });
      expect(r.result.stopReason).not.toBe(status === 'waiting' ? 'waiting' : 'no_progress');
      expect(r.leaked).toBe(false);
    });
    test(`${status}: valid declaration is acknowledged`, async () => {
      const r = await exercise({ status, attempts: REQUIRED_ATTEMPTS, nextCheck: 'tomorrow' });
      expect(r.response).toEqual({ ok: true, recorded: status });
      expect(r.leaked).toBe(false);
      if (status === 'waiting') expect(r.result.stopReason).toBe('waiting');
    });
  }
});
