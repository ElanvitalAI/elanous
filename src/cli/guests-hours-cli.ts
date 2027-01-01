import type { Command } from 'commander';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { scheduleEveningHours } from '../device-door/evening-hours.js';
import { guestsOn, guestsStatus } from '../device-door/guest-day.js';
import { guestOfferLines } from '../exec-requests/guest-graphs.js';

export interface GuestsHoursDeps {
  readonly root?: () => string;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  readonly error?: (line: string) => void;
  readonly setExitCode?: (code: number) => void;
}

export function registerGuestsHoursCommands(program: Command, deps: GuestsHoursDeps = {}): void {
  const rootOf = deps.root ?? getElanousConfigDir;
  const nowOf = deps.now ?? Date.now;
  const log = deps.log ?? console.log;
  const err = deps.error ?? console.error;
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  // Status is registered here as well, whether the parent already existed or not.
  guests.action(() => log(guestsStatus(rootOf(), nowOf())));
  const on = guests.commands.find((c) => c.name() === 'on') ?? guests.command('on').option('--occasion <text>', 'what is the occasion');
  const occ = on.options.find((o) => o.attributeName() === 'occasion');
  if (occ) occ.mandatory = false;
  on.option('--from <HH:MM>', 'when guest hours open (24h HH:MM)')
    .option('--until <HH:MM>', 'when guest hours close (24h HH:MM)')
    .action(async (options: { occasion?: string; from?: string; until?: string }) => {
      try {
        const root = rootOf(), now = nowOf();
        if (options.from !== undefined || options.until !== undefined) {
          scheduleEveningHours(root, { from: options.from, until: options.until, occasion: options.occasion }, now);
        } else {
          const notice = guestsOn(root, options.occasion ?? '', new Date(now));
          if (notice) log(notice);
        }
        log(guestsStatus(root, now));
        if (options.from === undefined && options.until === undefined) log(await guestOfferLines(root)); // with hours the list is written when they open
      } catch (e) {
        err(`Could not turn guests on: ${e instanceof Error ? e.message : String(e)}`);
        setExitCode(1);
      }
    });
}
