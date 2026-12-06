import { expect, test } from 'bun:test';
import { runGoalLoop } from './run-goal-loop.js';
import { childHarnessIncompleteSummary } from '../worker/fleet-child-harness.js';
import type { CoreTurnContext } from './types.js';

test('blocked acceptance carries the latest child verdict through an empty final turn into the capsule summary', async () => {
  const ctx = { sessionId: 'verdict-sim', messages: [{ role: 'user', content: 'implement' }], tools: [],
    dispatchTool: async () => null, signal: new AbortController().signal } as CoreTurnContext;
  let turn = 0;
  const scenarioTurns = 3; // One verdict turn and two empty acceptance turns.
  const result = await runGoalLoop(ctx, { maxIterations: scenarioTurns, runTurn: async (c) => {
    turn++;
    c.callbacks?.onTurnComplete?.([{ role: 'assistant', content: [{ type: 'tool_use', id: `goal-${turn}`, name: 'update_goal', input: { status: 'blocked', evidence: 'requires split', attempts: 2, nextCheck: 'split goal' } }] }]);
    return { stopReason: 'end_turn', finalText: turn === 1 ? 'verdict=needs-decompose: requires split\nMore detail' : '' };
  } });
  expect(result.finalText).toContain('verdict=needs-decompose: requires split');
  expect(childHarnessIncompleteSummary({ state: 'blocked', reason: 'blocked acceptance', turns: 3, sessionId: 'verdict-sim', reply: result.finalText }))
    .toContain('verdict=needs-decompose: requires split');
});

test('summary carries a bare first-line verdict and its reason', () => {
  for (const verdict of ['needs-decompose', 'indivisible', 'needs-design']) {
    const summary = childHarnessIncompleteSummary({ state: 'blocked', reason: 'blocked', turns: 1, sessionId: null, reply: `${verdict}: needs separate work\ndetail` });
    expect(summary).toContain(`verdict=${verdict} · ${verdict}: needs separate work`);
  }
});
