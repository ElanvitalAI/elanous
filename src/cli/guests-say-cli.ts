import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { ANNOUNCEMENT_DEFAULT_MS, publishAnnouncement } from '../device-door/say-to-all.js';

export function registerGuestsSayCommand(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('say <sentence>').description('Show a sentence on connected screens')
    .option('--for <duration>', 'how long to show it, for example 60s')
    .action((sentence: string, options: { for?: string }) => {
      try {
        let duration = ANNOUNCEMENT_DEFAULT_MS;
        if (options.for !== undefined) {
          const match = /^(\d+)(ms|s|m|h)$/u.exec(options.for);
          if (!match) throw new Error('Duration must be a positive number followed by ms, s, m or h.');
          const unit = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[match[2] as 'ms' | 's' | 'm' | 'h']; // not-policy: time unit conversion
          duration = Number(match[1]) * unit;
        }
        publishAnnouncement(effectiveInstanceRoot(), sentence, duration);
        console.log('Sentence published.');
      } catch (error) { console.error(`Could not publish sentence: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
    });
}
