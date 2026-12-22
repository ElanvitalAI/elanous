import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBenchCommands } from '../../../cli/bench-cli.js';
import { ledgeredComputerUse, readRunCosts } from '../../../rtcu/run-cost-ledger.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Attempt = { outcome: string; at?: string; unknown?: boolean };
async function report(ctx: SimWorldScenarioContext, events: Attempt[], line: string, legacy = false) {
  const root = join(ctx.universeRoot, ctx.scenarioId);
  for (const event of events) {
    let clock = 0;
    const invoke = ledgeredComputerUse(() => {
      clock += 25;
      return { ok: true, outcome: event.outcome,
        evidence: event.unknown ? {} : { tokenUsage: { inputTokens: 7, outputTokens: 3 } } };
    }, { now: () => clock, wallNow: () => Date.parse(event.at ?? '2026-12-21T00:00:00Z') });
    await invoke({ graphId: ctx.scenarioId, runId: 'retry', nodeId: ctx.world, stateRoot: root, outputs: {}, input: {} });
  }
  if (legacy) {
    const old = { ...readRunCosts(root)[0], recordedAt: undefined, attemptId: 'legacy' };
    appendFileSync(join(root, 'computer-use', 'run-cost.jsonl'), JSON.stringify(old) + '\n');
  }
  const invoke = async (...flags: string[]) => {
    const output: string[] = [];
    const program = new Command().exitOverride();
    registerBenchCommands(program, { write: text => output.push(text) });
    await program.parseAsync(['bench', 'run-weekly', '--state-root', root, '--week', '2026-12-21', ...flags],
      { from: 'user' });
    return output.join('\n');
  };
  const summary = JSON.parse(await invoke('--json'));
  const { week, runs, completed, interventions, elapsedMs, inputTokens, outputTokens, unknownUsage } = summary;
  assert.equal(`| ${week} | ${runs} | ${completed} | ${interventions} | ${elapsedMs} | ${inputTokens} | ${outputTokens} | ${unknownUsage} |`, line);
  assert.equal(summary.undated, legacy ? 1 : 0);
  const table = await invoke();
  assert(table.split('\n').includes(line));
  if (legacy) assert(table.includes('Excluded undated attempts: 1'));
  if (unknownUsage) assert(table.includes('Token counts exclude runs with unknown usage.'));
  ctx.recorder.event('rtcu.runs.weekly', summary);
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-RTCU-RUN-REPORT-WEEKLY-PROOF',
    title: 'Include retry costs and count only explicit help requests',
    run: ctx => report(ctx, ['done', 'needs-human', 'failed', 'rejected'].map(outcome => ({ outcome })),
      '| 2026-12-21 | 4 | 1 | 1 | 100 | 28 | 12 | 0 |'),
  },
  {
    id: 'RTCU-RUN-REPORT-WEEKLY-EMPTY',
    title: 'Keep a zero row when only adjacent weeks have runs',
    run: ctx => report(ctx, [
      { at: '2026-12-20T23:59:59.999Z', outcome: 'done' },
      { at: '2026-12-28T00:00:00Z', outcome: 'needs-human' },
    ], '| 2026-12-21 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |'),
  },
  {
    id: 'RTCU-RUN-REPORT-WEEKLY-PARTIAL',
    title: 'Count missing usage separately and exclude legacy undated attempts',
    run: ctx => report(ctx, [
      { outcome: 'done' }, { outcome: 'failed', unknown: true, at: '2026-12-27T23:59:59.999Z' },
    ], '| 2026-12-21 | 2 | 1 | 0 | 50 | 7 | 3 | 1 |', true),
  },
];
