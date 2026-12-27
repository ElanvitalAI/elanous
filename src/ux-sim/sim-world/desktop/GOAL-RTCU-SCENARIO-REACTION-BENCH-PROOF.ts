import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { renderReactionComparison, runReactionBench } from '../../../bench/bench.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SCENARIO-REACTION-BENCH-PROOF',
  title: 'Compare scenario reaction receipts across providers and preserve missing measurements',
  async run(ctx) {
    // The synthetic device emits [notice ms, act ms, mistakes, completed]. A lost event throws.
    const events = join(ctx.universeRoot, 'reactions.json');
    writeFileSync(events, JSON.stringify({
      alpha: [[10, 30, 0, true], [20, 60, 1, true], [30, 90000, 2, false]],
      beta: [[0, 20, 1, false], null, [10, 40, 0, true]],
    }));
    const rows = await runReactionBench([
      { provider: 'alpha', os: 'macOS', speedTier: 'fast' },
      { provider: 'beta', os: 'Windows', speedTier: 'standard' },
    ], 3, async ({ provider }, round) => {
      const event = JSON.parse(readFileSync(events, 'utf8'))[provider][round - 1];
      if (!event) throw new Error('Device disconnected');
      const [notice, act, misjudgments, completed] = event;
      return { stages: [{ stage: 'notice', latencyMs: notice }, { stage: 'act', latencyMs: act }], misjudgments, completed };
    });
    const receiptKeys = rows.map(({ provider, os, speedTier, round }) => [provider, os, speedTier, round]);
    const expectedKeys = [
      ['alpha', 'macOS', 'fast', 1], ['alpha', 'macOS', 'fast', 2], ['alpha', 'macOS', 'fast', 3],
      ['beta', 'Windows', 'standard', 1], ['beta', 'Windows', 'standard', 2], ['beta', 'Windows', 'standard', 3],
    ];
    if (!isDeepStrictEqual(receiptKeys, expectedKeys))
      return simWorldFailure(`expected receipt keys ${JSON.stringify(expectedKeys)}; observed ${JSON.stringify(receiptKeys)}`, 'Keep one identified receipt per arm and round');
    // Exercise the public report command with the actual serialized receipts.
    const receipts = join(ctx.universeRoot, 'receipts.json');
    writeFileSync(receipts, JSON.stringify(rows));
    const report = fileURLToPath(new URL('../../../../scripts/bench-report.ts', import.meta.url));
    const result = spawnSync('bun', [report, '--reaction', receipts], { cwd: ctx.universeRoot, encoding: 'utf8' });
    if (result.status !== 0)
      return simWorldFailure(result.error?.message ?? result.stderr, 'Read the reaction receipts with bench-report --reaction');
    const table = result.stdout.trimEnd();
    ctx.recorder.event('reaction-comparison', { rows, table });
    const trials = rows.map(({ provider, round, measurement: m }) =>
      [provider, round, m && [...m.stages.map(s => s.latencyMs), m.misjudgments, m.completed]]);
    if (!isDeepStrictEqual(trials, [
      ['alpha', 1, [10, 30, 0, true]], ['alpha', 2, [20, 60, 1, true]], ['alpha', 3, [30, 90000, 2, false]],
      ['beta', 1, [0, 20, 1, false]], ['beta', 2, null], ['beta', 3, [10, 40, 0, true]],
    ])) return simWorldFailure(JSON.stringify(trials), 'Keep every trial, including slow, incomplete and missing readings');

    const expected = [
      '| provider | OS | speed tier | stage latency ms (mean) | misjudgments | completed / trials | unmeasured |',
      '|---|---|---|---|---|---|---|',
      '| alpha | macOS | fast | notice: 20, act: 30030 | 3 | 2/3 | 0 |',
      '| beta | Windows | standard | notice: 5, act: 30 | 1 | 1/3 | 측정 불가 (1) |',
    ].join('\n');
    if (table !== expected)
      return simWorldFailure(`expected ${JSON.stringify(expected)}; observed ${JSON.stringify(table)}`, 'Render the comparison from the receipts');
    if (table !== expected) return simWorldFailure(table, 'Exclude missing values from means but retain the trial denominator');

    // Vary one grouping key at a time. A wholly unmeasured group has no numeric result.
    const baseline = { provider: 'alpha', os: 'macOS', speedTier: 'fast' };
    const variants = await runReactionBench([
      baseline, { ...baseline, provider: 'beta' }, { ...baseline, os: 'Windows' },
      { ...baseline, speedTier: 'standard' },
    ], 1, async ({ speedTier }) => ({
      // A clock reversal invalidates the whole reading, even if the device reports success.
      stages: [{ stage: 'notice', latencyMs: speedTier === 'standard' ? -1 : 0 }],
      misjudgments: 0, completed: true,
    }));
    const split = renderReactionComparison(variants).split('\n');
    ctx.recorder.event('reaction-grouping', { variants, split });
    if (variants[3]?.measurement !== null || split[2] !== '| alpha | macOS | fast | notice: 0 | 0 | 1/1 | 0 |')
      return simWorldFailure(split.join('\n'), 'Preserve measured zero and reject negative latency');
    if (split.length !== 6 || split[5] !== '| alpha | macOS | standard | 측정 불가 | 측정 불가 | 측정 불가 | 측정 불가 (1) |')
      return simWorldFailure(split.join('\n'), 'Group independently by provider, OS and speed tier');
    return { ok: true };
  },
}];
