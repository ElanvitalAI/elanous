import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { rehearse } from '../device-door/rehearse.js';

/** `eln guests rehearse`: fictional guests use the real local device door; no host answer is synthesized. */
export function registerGuestsRehearseCommand(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('rehearse').description('Walk a made-up evening through the real device door')
    .option('--minutes <number>', 'length of the uneven rehearsal', '10')
    .option('--seed <number>', 'repeatable arrival rhythm', '1')
    .action(async (options: { minutes: string; seed: string }) => {
      try {
        const minutes = Number(options.minutes), seed = Number(options.seed);
        if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('--minutes must be a positive number');
        if (!Number.isInteger(seed) || seed < 0) throw new Error('--seed must be a non-negative integer');
        const report = await rehearse({ root: effectiveInstanceRoot(), minutes, seed });
        console.log(`heard ${report.heard}, done ${report.done}, refused ${report.refused}`);
        console.log(`slowest ${report.slowest ? `${report.slowest.number} ${report.slowest.seconds?.toFixed(1)}s` : 'none'}`);
        console.log(`waited for a person ${report.waitedForPerson.length ? report.waitedForPerson.join(' | ') : 'none'}`);
        console.log('no rehearsal requests, book entry, or drawing remains');
        console.log('number | ended | seconds | sentence');
        for (const row of report.rows) console.log(`${row.number} | ${row.ended} | ${row.seconds === null ? '-' : row.seconds.toFixed(1)} | ${row.sentence}`);
      } catch (error) {
        console.error(`Could not rehearse guests: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
}
