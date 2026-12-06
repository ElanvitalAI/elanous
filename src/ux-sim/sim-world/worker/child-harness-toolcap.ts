// CHILD-HARNESS-TOOLCAP-STILL-TURN1 — replay synthetic core-turn events at the
// goal loop used by the si-pipeline implementation child (dev --implement).
import { runGoalLoop } from '../../../core-turn/run-goal-loop.js';
import type { CoreTurnResult } from '../../../core-turn/types.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

type ReplayTurn = CoreTurnResult & { readonly complete?: true };

const capped: ReplayTurn = {
  stopReason: 'end_turn',
  finalText: 'Tool budget exhausted.',
  toolBudgetExhausted: true,
};

async function replay(turns: readonly ReplayTurn[], maxIterations = 2) {
  const sessionId = 'siml-implementation';
  const observed: Array<{ sessionId?: string; continued: boolean }> = [];
  const result = await runGoalLoop({
    sessionId,
    messages: [{ role: 'user', content: 'Implement the cell and verify the change.' }],
    tools: [],
    dispatchTool: async () => null,
    signal: new AbortController().signal,
  }, {
    maxIterations,
    controlSpaceId: null,
    intentStallProvider: null,
    changedFiles: () => [],
    runTurn: async (ctx) => {
      const turn = turns[observed.length];
      if (!turn) throw new Error('Unexpected implementation turn');
      observed.push({
        sessionId: ctx.sessionId,
        continued: String(ctx.messages.at(-1)?.content).includes('[continue]'),
      });
      ctx.callbacks?.onTurnComplete?.(turn.complete ? [{
        role: 'assistant',
        content: [{ type: 'tool_use', name: 'update_goal', id: 'checked',
          input: { status: 'complete', evidence: 'Focused tests passed.' } }],
      }] : [{ role: 'assistant', content: turn.finalText }]);
      return turn;
    },
  });
  return { result, observed };
}

export async function replayChildHarnessToolCap(): Promise<SimWorldScenarioOutcome> {
  const complete: ReplayTurn = { stopReason: 'end_turn', finalText: 'Verified.', complete: true };
  // The simL report gives the affected count, not the individual transcripts.
  // Reconstruct four first-turn caps alongside four ordinary implementation exits.
  for (const [index, turns] of [
    [capped, complete], [complete], [capped, complete], [complete],
    [complete], [capped, complete], [complete], [capped, complete],
  ].entries()) {
    const observed = await replay(turns);
    if (!observed.result.goalComplete || observed.observed.length !== turns.length
      || observed.observed.some((turn, i) => turn.sessionId !== 'siml-implementation' || turn.continued !== (i > 0))) {
      return { ok: false, reason: `simL goal ${index + 1} did not finish in the original session.`, diff: JSON.stringify(observed) };
    }
  }

  // Repair-shaped interruption: a genuine failure after the first cap must
  // reach the graph as failure even if its output mentions the budget.
  const failed = await replay([capped, { stopReason: 'error', finalText: 'Repair failed after the tool budget was spent.' }]);
  if (failed.result.stopReason !== 'error' || failed.result.goalComplete || failed.observed.length !== 2) {
    return { ok: false, reason: 'A repair failure must remain terminal.', diff: JSON.stringify(failed) };
  }

  const exhausted = await replay([capped, capped]);
  if (exhausted.result.stopReason !== 'max_iterations' || exhausted.result.goalComplete || exhausted.observed.length !== 2) {
    return { ok: false, reason: 'Repeated tool caps must respect the goal iteration limit.', diff: JSON.stringify(exhausted) };
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-TOOLCAP-STILL-TURN1',
  title: 'The graph implementation child continues after its first tool budget is spent',
  run: replayChildHarnessToolCap,
}];
