import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { readRunCosts, tokenUsage } from '../rtcu/run-cost-ledger.js';
import { reactionWeek } from './reaction-weekly-cli.js';

// One capability attempt per row, assigned to the UTC week in which it finished.
function weeklyRuns(root: string, week: string) {
  const { start, end } = reactionWeek(week);
  let runs = 0, completed = 0, interventions = 0, undated = 0;
  let elapsedMs = 0, inputTokens = 0, outputTokens = 0, unknownUsage = 0;
  for (const row of readRunCosts(root)) {
    const at = Date.parse(row.recordedAt ?? '');
    if (!Number.isFinite(at)) { undated++; continue; }
    if (at < start || at >= end) continue;
    if (row.kind !== 'rtcu.run-cost@1' || !Number.isFinite(row.elapsedMs) || row.elapsedMs < 0)
      throw new Error('Invalid screen run cost row');
    runs++;
    if (row.outcome === 'done') completed++;
    if (row.outcome === 'needs-human') interventions++;
    elapsedMs += row.elapsedMs;
    const usage = row.usageStatus === 'reported' && tokenUsage(row.tokens);
    if (!usage) { unknownUsage++; continue; }
    inputTokens += usage.inputTokens;
    outputTokens += usage.outputTokens;
  }
  return { week, runs, completed, interventions, elapsedMs, inputTokens, outputTokens, unknownUsage, undated };
}

function render(summary: ReturnType<typeof weeklyRuns>) {
  const { week, runs, completed, interventions, elapsedMs, inputTokens, outputTokens, unknownUsage, undated } = summary;
  return [
    '| UTC week starting | Runs | Completed | Help requested | Elapsed (ms) | Reported input tokens | Reported output tokens | Runs missing usage |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    `| ${week} | ${runs} | ${completed} | ${interventions} | ${elapsedMs} | ${inputTokens} | ${outputTokens} | ${unknownUsage} |`,
    ...(unknownUsage ? ['Token counts exclude runs with unknown usage.'] : []),
    ...(undated ? [`Excluded undated attempts: ${undated}`] : []),
  ].join('\n');
}

export function registerRunWeeklyCommand(bench: Command, deps: { write?: (line: string) => void }) {
  bench.command('run-weekly')
    .description('Show weekly screen run completions, interventions and costs')
    .requiredOption('--week <monday>', 'UTC week start (YYYY-MM-DD)')
    .option('--state-root <directory>', 'Instance root containing computer-use/run-cost.jsonl')
    .option('--json', 'Emit the weekly row as JSON')
    .action((opts: { stateRoot?: string; week: string; json?: boolean }, command: Command) => {
      try {
        const summary = weeklyRuns(opts.stateRoot ?? effectiveInstanceRoot(), opts.week);
        (deps.write ?? console.log)(opts.json ? JSON.stringify(summary) : render(summary));
      } catch (error) {
        command.error(`Cannot read weekly screen runs: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
}
