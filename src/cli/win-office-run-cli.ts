// WINGRID-RUN-DOOR — `eln win office run "<task>"`: one command gives a job to every Windows PC of
// the office and prints one receipt. One line for each PC and one for the whole; a PC that did not
// finish ends the command with an error (exit code 1).
import type { Command } from 'commander';
import { OFFICE_FANOUT_JOB, runOfficeJob, type OfficeJob } from '../rtcu/office-fanout-job.js';
import { officeParallelsHost, type OfficeParallelsHostOptions } from '../rtcu/office-parallels-host.js';
import type { OfficeDeps } from '../land-graph/win-office.js';

/** Register `win office run` — the office fan-out door (cells WINGRID-RUN-DOOR, OFFICE-FANOUT-JOB). */
export function registerWinOfficeRunCommand(office: Command, deps: (carrier: string) => Promise<OfficeDeps>,
  hostOptions?: OfficeParallelsHostOptions) {
  office.command('run')
    .description('Give one job to every Windows PC of the office and print one receipt')
    .requiredOption('--carrier <host>', 'Carrier from world facts')
    .argument('<task>', 'Harmless guest task (PowerShell text; steps only read or write files)')
    .action(async (task: string, opts: { carrier: string }) => {
      // Own process: without this sink win.office reaches only the file trail, never `elanous logs`.
      try { await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('cli'); }
      catch (error) { console.error(`win office: log store unavailable, continuing (${error instanceof Error ? error.message : String(error)})`); }
      try {
        const officeDeps = await deps(opts.carrier);
        const host = officeParallelsHost(opts.carrier, officeDeps, hostOptions);
        const job: OfficeJob = { kind: OFFICE_FANOUT_JOB, targetTags: ['office'], task: String(task) };
        const receipt = await runOfficeJob(job, host);
        // One line for each PC and one for the whole; never per-PC streaming during the run.
        const rows = receipt.deviceReceipts ?? [];
        for (const row of rows) {
          const failure = receipt.failures.find(failure => failure.pc === row.device);
          console.log(`${row.device}: ${row.status}${failure ? ` — ${failure.reason}` : ''}`);
        }
        const total = rows.length || receipt.success.length + receipt.failures.length;
        const summary = receipt.setupFailure
          ? `Office fan-out failed: ${receipt.setupFailure.reason}`
          : `Office fan-out: ${receipt.success.length}/${total} PCs completed.` +
            (receipt.failures.length ? ` Attention: ${receipt.failures.map(failure => `${failure.pc}: ${failure.reason}`).join('; ')}.` : '');
        console.log(summary);
        if (receipt.status !== 'done') process.exitCode = 1;
      } catch (error) {
        console.error(`win office run: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
}
