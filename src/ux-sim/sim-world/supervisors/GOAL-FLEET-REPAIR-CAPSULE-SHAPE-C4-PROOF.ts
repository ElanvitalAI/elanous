import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { implementWithBudgetRetry } from '../../../self-implement/implement-budget.js';
import { driveSiPipeline } from '../../../self-implement/stages/si-engine.js';
import { readGraphRunFailure } from '../../../worker/child-harness-graph.js';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FLEET-REPAIR-CAPSULE-SHAPE-C4-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Empty tool budgets get one larger attempt.',
  async run(ctx) {
    try {
      const goal = { id: 'sample', goal: 'Fix the gate' };
      const replay = async (retry?: () => number) => {
        const attempts: number[] = [];
        const result = await implementWithBudgetRetry(async input => {
          attempts.push(input.retryMultiplier ?? 1);
          return { ok: false, summary: 'TOOL CALL REJECTED — tool-loop budget exhausted at 20/20 turns.',
            terminalStatus: { changed: false, reached: false, toolCalls: 105, timedOut: false } };
        }, { cwd: ctx.universeRoot, feature: goal.goal, runId: goal.id }, retry);
        return { result, attempts };
      };
      const { result, attempts } = await replay();
      equal(result.ok, false);
      deepStrictEqual(attempts, [1, 2]);
      deepStrictEqual((await replay(() => 1)).attempts, [1]);
      const run = await driveSiPipeline({ runId: goal.id, graphStateRoot: ctx.universeRoot, hasMainSync: () => false,
        reworkStep: async () => 'implement', implementStep: async () => result.ok ? 'gate' : 'aborted',
        gateStep: async () => 'review', reviewStep: async () => 'land', enterLandPhase: () => { throw Error('Unexpected landing'); },
        getIterationResult: () => ({ stage: 'aborted', node: 'implement', ok: false, outcome: 'abandoned', detail: result.summary }),
      });
      const detail = readGraphRunFailure(ctx.universeRoot, 'si-pipeline', run.graphRunId!, { implement: 'agent' });
      ok(detail?.includes('implement-abort=tool-budget-no-change'), detail ?? 'Missing implement node failure');
      const end = withImplementAbort({ state: 'blocked', reason: 'terminal aborted (failed)', turns: 1, sessionId: null, reply: '' }, detail, goal.id);
      ok(end.reply.endsWith('CHILD_RESULT sample pr=none implement-abort=tool-budget-no-change'));
      equal(classifyEnvelope(childHarnessIncompleteSummary(end), loadFleetConductorPolicy()).cls, 'tool-budget-no-change');
      ctx.recorder.event('fleet.repair', { attempts, detail, retryOff: 'RED' });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'Fleet capsule contract failed', diff: error instanceof Error ? error.stack ?? error.message : String(error) }; }
  },
}];
