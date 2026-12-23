import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { readGraphRunFailure } from '../../../worker/child-harness-graph.js';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { execFileSync } from 'node:child_process';
import { seams } from '../../../self-implement/test-seams.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import { streamLLMWithTools } from '../../../llm.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { implementAbortClass, implementWithBudgetRetry, implementChildOptions, implementTurnOptions, retryFactor } from '../../../self-implement/implement-budget.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-REPAIR-CAPSULE-SHAPE-C4-PROOF.js';

test('retry mutation and classified graph failure', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-shape-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual(expect.objectContaining({ retryOff: 'RED' }));
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('abort classes and materialized or timed-out attempts', async () => {
  // c4763be8b6 (#51854) added an optional source parameter to implementAbortClass; wrap so .map does not pass the array index.
  expect(['finished child changes could not be committed: unmerged files', 'fake-llm', 'brain call failed',
    'wallclock-cap', 'no detail'].map(detail => implementAbortClass(detail))).toEqual(['commit-unmerged', 'fake-llm', 'brain-call-failed', 'wallclock', 'other']);
  for (const changed of [true, false]) {
    let calls = 0;
    await implementWithBudgetRetry(async () => {
      calls++;
      return { ok: changed, summary: 'tool-loop budget exhausted', terminalStatus: { changed, timedOut: !changed, reached: false, toolCalls: 1 } };
    }, { cwd: '.', feature: 'test', runId: 'test' });
    expect(calls).toBe(1);
  }
});

test('the child options carry a bounded multiplier to the real tool loop', async () => {
  expect(implementTurnOptions(implementChildOptions())).toEqual({});
  // 출처: #48332 C4 mutation fixture — three tool calls precede the fourth, final answer.
  const maxTurns = 3;
  expect(retryFactor({ multiplier: 40, max_multiplier: maxTurns })).toBe(3);
  expect(retryFactor({ multiplier: -1, max_multiplier: maxTurns })).toBe(2);
  const run = async (factor?: number) => {
    let calls = 0;
    await streamLLMWithTools([{ role: 'user', content: 'Inspect the packages' }], {
      onText() {}, dispatchTool: async () => 'ok',
    }, {
      ...implementTurnOptions(implementChildOptions(factor)), maxTurns,
      tools: [{ name: 'Inspect', description: 'Inspect package', parameters: { type: 'object', properties: {} } }],
      provider: {
        name: 'simulation', defaultModel: 'simulation', available: () => true,
        async *chat() { yield 'unused'; },
        async *streamChat() {
          calls++;
          if (calls <= maxTurns) yield { type: 'tool_call' as const, id: String(calls), name: 'Inspect', args: { index: calls } };
          else yield { type: 'text' as const, delta: 'done' };
        },
      },
    });
    return calls;
  };
  // Keep the gate's global fake from replacing the in-memory provider. No HTTP routes are allowed.
  await withRealProviderFakeFetchDevice([{ url: '/unexpected', response: Response.error() }], async device => {
    expect(await run()).toBe(3);
    expect(await run(retryFactor())).toBe(4);
    expect(device.calls()).toEqual([]);
  });
});

test('the implement node retries once and records the classified terminal reason', async () => {
  const calls: number[] = [];
  const result = await runSelfImplement({ feature: 'repair the gate', memory: false, seams: seams({
    implement: async input => {
      calls.push(input.retryMultiplier ?? 1);
      return { ok: false, summary: 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED',
        terminalStatus: { timedOut: false, reached: false, changed: false, toolCalls: 105 } };
    },
  }) });
  expect(calls).toEqual([1, 2]);
  expect(result).toMatchObject({ stage: 'aborted', node: 'implement', implementAbortReason: 'tool-budget-no-change' });
});

test('a capped PTY on an existing repair branch gets one larger attempt and keeps the new change', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'implement-retry-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd });
  const budgets: number[] = [];
  try {
    git('init', '-q', '-b', 'main');
    const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty');
    commit();
    git('switch', '-qc', 'repair');
    writeFileSync(join(cwd, 'existing'), 'old');
    git('add', 'existing');
    commit();
    const { implement } = defaultSeams({
      ptyAvailable: () => true,
      runHeadlessGoalLoopPty: async opts => {
        budgets.push(implementTurnOptions(opts.childEnv).toolTurnMultiplier ?? 1);
        if (budgets.length === 2) writeFileSync(join(cwd, 'new'), 'fixed');
        return { ok: true, reachedCompletion: false, transcript: 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED',
          toolCalls: 10, timedOut: false, exitReason: 'child-exit', exitCode: 0, ptyId: 'fixture' };
      },
    });
    const result = await implementWithBudgetRetry(implement, { cwd, feature: 'Fix the gate', runId: 'retry-test' });
    expect(budgets).toEqual([1, 2]);
    expect(result.ok).toBe(true);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

for (const reason of ['other', 'wallclock'] as const) {
  test(`implement preserves ${reason} through graph, CHILD_RESULT and conductor`, async () => {
    const timeout = reason === 'wallclock';
    let calls = 0;
    const result = await runSelfImplement({ feature: 'repair the gate', memory: false,
      ...(timeout ? { stepTimeouts: { implement: 10 } } : {}),
      seams: seams({ implement: async () => {
        calls++;
        if (timeout) return new Promise<never>(() => {});
        return { ok: false, summary: calls === 1 ? 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED' : 'General error',
          terminalStatus: { timedOut: false, reached: false, changed: false, toolCalls: 1 } };
      } }),
    });
    expect(calls).toBe(timeout ? 1 : 2);
    expect(result).toMatchObject({ stage: timeout ? 'timed-out' : 'aborted', implementAbortReason: reason });
    const detail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', result.graphRunId!, { implement: 'agent' });
    expect(detail).toContain(`implement-abort=${reason}`);
    const end = withImplementAbort({ state: 'blocked', reason: 'failed', turns: 1, sessionId: null, reply: '' }, detail, 'sample');
    expect(end.reply.trim()).toBe(`CHILD_RESULT sample pr=none implement-abort=${reason}`);
    expect(classifyEnvelope(childHarnessIncompleteSummary(end), loadFleetConductorPolicy()).cls).toBe(reason);
  });
}

for (const missing of ['start HEAD', 'post-child status']) {
  for (const timedOut of [false, true]) test(`unknown ${missing} with timedOut=${timedOut} fails without fallback or budget retry`, async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'implement-unknown-'));
    let launches = 0;
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd });
      if (missing === 'post-child status') execFileSync('git', ['-c', 'user.name=Test', '-c',
        'user.email=test@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty'], { cwd });
      const { implement } = defaultSeams({
        ptyAvailable: () => true,
        runHeadlessGoalLoopPty: async () => {
          launches++;
          if (missing === 'post-child status') writeFileSync(join(cwd, '.git', 'index'), 'invalid');
          return { ok: true, reachedCompletion: false, transcript: 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED',
            toolCalls: 1, timedOut, exitReason: timedOut ? 'soft-timeout' : 'child-exit', exitCode: 0, ptyId: 'fixture' };
        },
        spawnSync: () => { launches++; throw Error('Unexpected fallback'); },
      });
      const result = await runSelfImplement({ feature: 'Fix the gate', memory: false,
        seams: seams({ implement: input => implement({ ...input, cwd }) }),
      });
      expect(launches).toBe(1);
      const reason = timedOut ? 'wallclock' : 'other';
      expect(result).toMatchObject({ ok: false, stage: 'aborted', implementAbortReason: reason,
        detail: expect.stringContaining('Unable to measure') });
      if (timedOut) expect(result.implementTerminalStatus).toMatchObject({ timedOut: true, changed: null });
      else expect(result.implementTerminalStatus).toBeUndefined();
      const detail = readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', result.graphRunId!, { implement: 'agent' });
      expect(detail).toContain(`implement-abort=${reason}`);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });
}
