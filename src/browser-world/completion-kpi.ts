import type { Command } from 'commander';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { parseWorldPolicy } from './policy.js';
import { BROWSER_RUN_COMPLETE, StepLedger, validBrowserActorKey } from './receipts.js';

export interface BrowserCompletionKpi {
  day: string;
  tasks: number;
  completed: number;
  completedWithoutHint: number;
  assisted: number;
  uncorrelatedSteps: number;
  rate: number | null;
}

/** One UTC start-day cohort, derived from the existing receipts (no second ledger).
 * Only explicitly correlated actor runs are tasks. An absent completion stays in the denominator.
 * Later receipts update the original cohort; the last non-hint receipt must be a successful completion.
 * Human hints, handoff/takeover and decision cards conservatively count as assistance.
 */
export function browserCompletionKpi(ledger: StepLedger, day: string): BrowserCompletionKpi {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
    throw new Error('Use a valid UTC day (YYYY-MM-DD).');
  }
  const row: BrowserCompletionKpi = { day, tasks: 0, completed: 0, completedWithoutHint: 0, assisted: 0, uncorrelatedSteps: 0, rate: null };
  const runs = new Map<string, ReturnType<StepLedger['list']>>();
  for (const step of ledger.list().reverse()) {
    if (!validBrowserActorKey(step.actorId) || !validBrowserActorKey(step.run)) {
      if (step.at.slice(0, 10) === day) row.uncorrelatedSteps++;
      continue;
    }
    const key = JSON.stringify([step.actorId, step.run]);
    const steps = runs.get(key) ?? [];
    steps.push(step);
    runs.set(key, steps);
  }
  for (const steps of runs.values()) {
    // A completion or hint alone cannot manufacture an attempted task.
    const first = steps.find(s => s.action !== BROWSER_RUN_COMPLETE && s.action !== 'human-hint');
    if (!first || first.at.slice(0, 10) !== day) continue;
    row.tasks++;
    const assisted = steps.some(s => !!s.card || ['human-hint', 'handoff', 'takeover'].includes(s.action));
    if (assisted) row.assisted++;
    const last = steps.filter(s => s.action !== 'human-hint').at(-1)!;
    const completed = last.action === BROWSER_RUN_COMPLETE && last.status === 'ok' && !last.tool && !last.card;
    if (completed) row.completed++;
    if (completed && !assisted) row.completedWithoutHint++;
  }
  row.rate = row.tasks ? row.completedWithoutHint / row.tasks : null;
  return row;
}

/** Shared public CLI entry, also exercised by the supervisors scene with an isolated ledger. */
export function registerBrowserCompletionKpi(world: Command, ledger = () => new StepLedger(getElanousConfigDir(), parseWorldPolicy())): void {
  world.command('kpi')
    .description('One UTC start-day row: completed browser tasks without recorded human assistance / all actor tasks')
    .option('--day <date>', 'UTC cohort day (YYYY-MM-DD); defaults to today')
    .option('--json', 'JSON output')
    .action((o: { day?: string; json?: boolean }) => {
      const row = browserCompletionKpi(ledger(), o.day ?? new Date().toISOString().slice(0, 10));
      console.log(o.json ? JSON.stringify(row) : `${row.day} browser completion without hints: ${row.completedWithoutHint}/${row.tasks} (${row.rate === null ? 'unmeasured' : `${(row.rate * 100).toFixed(1)}%`}) · assisted ${row.assisted} · uncorrelated steps ${row.uncorrelatedSteps}`);
    });
  world.command('hint <actorId> <runId>')
    .description('Record that a person supplied a hint to a browser task (no hint content is stored)')
    .action((actorId: string, run: string) => {
      if (!validBrowserActorKey(actorId) || !validBrowserActorKey(run)) throw new Error('Supply valid browser actor and run IDs.');
      ledger().record({ actorId, run, surface: 'cli', kind: 'decide', action: 'human-hint', url: '', title: '', input: '', status: 'ok', result: 'Human hint supplied.', ms: 0 });
    });
}
