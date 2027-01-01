import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { implementWithBudgetRetry } from '../../../self-implement/implement-budget.js';
import '../../../self-implement/orchestrator.js';
import '../../../self-implement/seams.js';
import { driveSiPipeline } from '../../../self-implement/stages/si-engine.js';
import '../../../self-implement/test-seams.js';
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

      // 48342#1: timed-out child with unmeasurable Git state preserves wallclock
      const unknownCwd = mkdtempSync(join(ctx.universeRoot, 'implement-unknown-'));
      try {
        execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: unknownCwd });
        const { implement } = defaultSeams({
          ptyAvailable: () => true,
          runHeadlessGoalLoopPty: async () => ({
            ok: true, reachedCompletion: false, transcript: 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED',
            toolCalls: 1, timedOut: true, exitReason: 'soft-timeout', exitCode: 0, ptyId: 'fixture',
          }),
          spawnSync: () => { throw Error('Unexpected fallback'); },
        });
        const unknownTimeout = await runSelfImplement({ feature: goal.goal, memory: false,
          seams: seams({ implement: input => implement({ ...input, cwd: unknownCwd }) }),
        });
        equal(unknownTimeout.ok, false);
        equal(unknownTimeout.stage, 'aborted');
        equal(unknownTimeout.implementAbortReason, 'wallclock');
        equal(unknownTimeout.implementTerminalStatus?.timedOut, true);
        equal(unknownTimeout.implementTerminalStatus?.changed, null);
        const unknownDetail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', unknownTimeout.graphRunId!, { implement: 'agent' });
        ok(unknownDetail?.includes('implement-abort=wallclock'), unknownDetail ?? 'Missing implement-abort=wallclock');
      } finally { rmSync(unknownCwd, { recursive: true, force: true }); }

      // 48342#2: second no-change failure classified as 'other' preserves 'other'
      let otherCalls = 0;
      const otherRun = await runSelfImplement({ feature: goal.goal, memory: false,
        seams: seams({ implement: async () => {
          otherCalls++;
          return { ok: false, summary: otherCalls === 1 ? 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED' : 'General error',
            terminalStatus: { timedOut: false, reached: false, changed: false, toolCalls: 1 } };
        } }),
      });
      equal(otherCalls, 2);
      equal(otherRun.stage, 'aborted');
      equal(otherRun.implementAbortReason, 'other');
      const otherDetail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', otherRun.graphRunId!, { implement: 'agent' });
      ok(otherDetail?.includes('implement-abort=other'), otherDetail ?? 'Missing implement-abort=other');
      const otherEnd = withImplementAbort({ state: 'blocked', reason: 'failed', turns: 1, sessionId: null, reply: '' }, otherDetail, goal.id);
      equal(otherEnd.reply.trim(), 'CHILD_RESULT sample pr=none implement-abort=other');
      equal(classifyEnvelope(childHarnessIncompleteSummary(otherEnd), loadFleetConductorPolicy()).cls, 'other');

      // 48342#3: parent StepTimeoutError preserves implementAbortReason: 'wallclock'
      let wallclockCalls = 0;
      const wallclockRun = await runSelfImplement({ feature: goal.goal, memory: false, stepTimeouts: { implement: 10 },
        seams: seams({ implement: async () => { wallclockCalls++; return new Promise<never>(() => {}); } }),
      });
      equal(wallclockCalls, 1);
      equal(wallclockRun.stage, 'timed-out');
      equal(wallclockRun.implementAbortReason, 'wallclock');
      const wallclockDetail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', wallclockRun.graphRunId!, { implement: 'agent' });
      ok(wallclockDetail?.includes('implement-abort=wallclock'), wallclockDetail ?? 'Missing implement-abort=wallclock');
      const wallclockEnd = withImplementAbort({ state: 'blocked', reason: 'failed', turns: 1, sessionId: null, reply: '' }, wallclockDetail, goal.id);
      equal(wallclockEnd.reply.trim(), 'CHILD_RESULT sample pr=none implement-abort=wallclock');
      equal(classifyEnvelope(childHarnessIncompleteSummary(wallclockEnd), loadFleetConductorPolicy()).cls, 'wallclock');

      // Exercise the real implement entry and its graph for each terminal cause. Only the child process is simulated.
      for (const scenario of ['missing-head', 'missing-status', 'other', 'wallclock'] as const) {
        let launches = 0;
        let implement: ReturnType<typeof seams>['implement'];
        const unknown = scenario === 'missing-head' || scenario === 'missing-status';
        if (unknown) {
          const cwd = mkdtempSync(join(ctx.universeRoot, `${scenario}-`));
          execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
          if (scenario === 'missing-status') execFileSync('git', ['-c', 'user.name=Test', '-c',
            'user.email=test@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty'], { cwd });
          const child = defaultSeams({
            ptyAvailable: () => true,
            runHeadlessGoalLoopPty: async () => {
              launches++;
              if (scenario === 'missing-status') writeFileSync(join(cwd, '.git', 'index'), 'invalid');
              return { ok: true, reachedCompletion: false, transcript: 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED',
                toolCalls: 1, timedOut: true, exitReason: 'soft-timeout', exitCode: 0, ptyId: 'fixture' };
            },
            spawnSync: () => { throw Error('Unexpected child fallback'); },
          }).implement;
          implement = input => child({ ...input, cwd });
        } else {
          implement = async () => {
            launches++;
            if (scenario === 'wallclock') return new Promise<never>(() => {});
            return { ok: false, summary: launches === 1 ? 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED' : 'General error',
              terminalStatus: { timedOut: false, reached: false, changed: false, toolCalls: 1 } };
          };
        }
        const reason = scenario === 'other' ? 'other' : 'wallclock';
        const terminal = await runSelfImplement({ feature: 'repair the gate', memory: false,
          ...(scenario === 'wallclock' ? { stepTimeouts: { implement: 10 } } : {}), seams: seams({ implement }) });
        equal(launches, scenario === 'other' ? 2 : 1, `${scenario}: child attempts`);
        equal(terminal.implementAbortReason, reason, `${scenario}: final reason`);
        if (unknown) {
          ok(terminal.detail?.includes('Unable to measure'), `${scenario}: measurement failure`);
          equal(terminal.implementTerminalStatus?.timedOut, true, `${scenario}: child timeout`);
          equal(terminal.implementTerminalStatus?.changed, null, `${scenario}: unknown change state`);
        }
        const graphDetail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', terminal.graphRunId!, { implement: 'agent' });
        ok(graphDetail?.includes(`implement-abort=${reason}`), `${scenario}: graph reason: ${graphDetail}`);
        const handed = withImplementAbort({ state: 'blocked', reason: 'failed', turns: 1, sessionId: null, reply: '' }, graphDetail, goal.id);
        equal(handed.reply.trim(), `CHILD_RESULT sample pr=none implement-abort=${reason}`, `${scenario}: child result`);
        equal(classifyEnvelope(childHarnessIncompleteSummary(handed), loadFleetConductorPolicy()).cls, reason, `${scenario}: conductor`);
        ctx.recorder.event('fleet.final-cause', { scenario, reason, launches });
      }
      ctx.recorder.event('fleet.repair', { attempts, detail, retryOff: 'RED' });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'Fleet capsule contract failed', diff: error instanceof Error ? error.stack ?? error.message : String(error) }; }
  },
}];
