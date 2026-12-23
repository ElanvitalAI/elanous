import type { Command } from 'commander';
import { createRecipeStore } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { renderReactionBench } from '../graph-runner/capability-providers/reaction-bench.js';

/** UTC calendar week, Monday inclusive through next Monday exclusive. */
export function reactionWeek(date: string): { start: number; end: number } {
  const start = Date.parse(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start)
    || new Date(start).toISOString().slice(0, 10) !== date || new Date(start).getUTCDay() !== 1) {
    throw new Error('--week must be a UTC Monday in YYYY-MM-DD format');
  }
  return { start, end: start + 7 * 24 * 60 * 60 * 1000 };
}

export function registerReactionWeeklyCommand(bench: Command, deps: { write?: (line: string) => void } = {}): void {
  bench.command('reaction-weekly')
    .description('Show reaction samples for one UTC calendar week')
    .requiredOption('--dir <directory>', 'Recipe store directory containing reaction.jsonl')
    .requiredOption('--week <monday>', 'UTC week start (YYYY-MM-DD)')
    .option('--json', 'Emit the week bounds, excluded undated count, and sample rows as JSON')
    .action((opts: { dir: string; week: string; json?: boolean }, command: Command) => {
      try {
        const { start, end } = reactionWeek(opts.week);
        // Reading the benchmark never opens the signing-key backend or writes recipes.
        const all = createRecipeStore(opts.dir, undefined).reactions();
        const timestamp = (row: typeof all[number]) => row.recordedAt ? Date.parse(row.recordedAt) : NaN;
        const dated = (row: typeof all[number]) => Number.isFinite(timestamp(row));
        const undated = all.filter(row => !dated(row)).length;
        const rows = all.filter(row => dated(row) && timestamp(row) >= start && timestamp(row) < end);
        const report = { start: new Date(start).toISOString(), endExclusive: new Date(end).toISOString(), undated, rows };
        const write = deps.write ?? console.log;
        write(opts.json ? JSON.stringify(report) : [
          `Weekly reaction benchmark: ${report.start} <= recordedAt < ${report.endExclusive}`,
          `Samples: ${rows.length}; excluded undated rows: ${undated}`,
          ...(rows.length ? [] : ['No dated reaction samples in this week.']),
          renderReactionBench(rows),
        ].join('\n'));
      } catch (error) {
        command.error(`Cannot read weekly reaction benchmark: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
}
