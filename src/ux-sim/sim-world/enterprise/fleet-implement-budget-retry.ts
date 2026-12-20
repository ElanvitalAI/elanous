import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { readGraphRunFailure } from '../../../worker/child-harness-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-IMPLEMENT-BUDGET-RETRY',
  title: 'Implement budget retry and classified aborts',
  async run(ctx) {
    try {
      const cases = [
        ['IMPLEMENT_TOOL_BUDGET_EXHAUSTED', 'tool-budget-no-change', [1, 2]],
        ['unmerged files', 'commit-unmerged', [1]],
        ['fake-llm', 'fake-llm', [1]],
        ['brain call failed', 'brain-call-failed', [1]],
        ['wallclock timeout', 'wallclock', [1]],
        ['unexpected error', 'other', [1]],
      ] as const;
      for (const [summary, reason, expectedCalls] of cases) {
        const calls: number[] = [];
        const result = await runSelfImplement({ feature: 'Repair the gate', memory: false, seams: seams({
          createWorktree: async ({ branch, base }) => ({ path: join(ctx.universeRoot, reason), branch, base, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) }),
          implement: async input => {
            calls.push(input.retryMultiplier ?? 1);
            return { ok: false, summary, terminalStatus: { changed: false, reached: false, timedOut: false, toolCalls: 10 } };
          },
        }) });
        deepStrictEqual(calls, expectedCalls);
        equal(result.stage, 'aborted');
        equal(result.implementAbortReason, reason);
        const detail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', result.graphRunId!, { implement: 'agent' });
        match(detail ?? '', new RegExp(`implement-abort=${reason}`));
        ctx.recorder.event('implement.abort', { reason, calls, detail });
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Implement retry or abort classification failed', diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
