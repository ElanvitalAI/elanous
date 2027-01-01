import type { Command } from 'commander';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { guestsOff, guestsOn, guestsStatus } from '../device-door/guest-day.js';
import { guestOfferLines } from '../exec-requests/guest-graphs.js';
import { guestRequestReport } from '../device-door/erase-guests.js';

export function registerGuestsCommands(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.description('Manage an evening with guests').action(() => console.log(guestsStatus(getElanousConfigDir())));
  guests.command('on').requiredOption('--occasion <text>', 'what is the occasion').action(async (options: { occasion: string }) => {
    try { const notice = guestsOn(getElanousConfigDir(), options.occasion); if (notice) console.log(notice); console.log(await guestOfferLines(getElanousConfigDir())); console.log(guestsStatus(getElanousConfigDir())); }
    catch (e) { console.error(`Could not turn guests on: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
  const existingReport = guests.commands.find((command) => command.name() === 'report');
  const reportCommand = existingReport ?? guests.command('report').description('Count completed requests from closed guest days');
  const reportCounts = () => {
    try {
      const report = guestRequestReport(getElanousConfigDir());
      console.log(`Completed (all closed guest days): ${report.completed}\nFailed (all closed guest days): ${report.failed}\nRefused at device door (latest guest day): ${report.refused ?? 'unavailable'}\nInternet-wait time, summed across wishes (latest guest day): ${report.waitingMs ?? 'unavailable'} ms\nObserved internet outage affecting wishes, overlapping waits counted once (latest guest day): ${report.observedOutageMs ?? 'unavailable'} ms`);
    } catch {
      console.error('Guest request counts are unavailable. Check that guest time has ended and all requests have finished.');
      process.exitCode = 1;
    }
  };
  if (existingReport) reportCommand.hook('postAction', reportCounts);
  else reportCommand.action(reportCounts);
  guests.command('off').action(() => {
    try { guestsOff(getElanousConfigDir()); console.log(guestsStatus(getElanousConfigDir())); }
    catch (e) { console.error(`Could not turn guests off: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
}
