import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { talksToday } from '../live-eyes/rows.js';

export function registerLiveEyesCommand(program: Command, deps: { root?: () => string; now?: () => Date; write?: (text: string) => void } = {}): void {
  program.command('live-eyes').description('Show today’s live talks and their costs').option('--json', 'Output JSON').action((opts: { json?: boolean }) => {
    const report = talksToday((deps.root ?? effectiveInstanceRoot)(), deps.now?.());
    const show = (value: number | null) => value === null ? 'unknown' : String(value);
    const lines = report.talks.map(t => `${t.id} | ${show(t.seconds)} s | $${show(t.usd)} | first sound ${show(t.firstSoundMs)} ms | jobs ${show(t.jobs)} | ${t.reason}`);
    (deps.write ?? console.log)(opts.json ? JSON.stringify(report) : [...(lines.length ? lines : [report.damaged ? 'No readable live talks today.' : 'No live talks today.']), ...(report.damaged ? ['Some ledger rows could not be read.'] : []), `Today: ${show(report.totals.seconds)} s | $${show(report.totals.usd)}`].join('\n'));
  });
}
