import type { Command } from 'commander';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { guestReport } from '../device-door/report.js';

export function registerGuestsReportCommand(program: Command): void {
  const guests = program.commands.find(c => c.name() === 'guests') ?? program.command('guests');
  guests.command('report').description('Capture or read guest wish counts').action(() => {
    try { console.log(guestReport(getElanousConfigDir())); }
    catch (error) { console.error(`Could not make guest report: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
  });
}
