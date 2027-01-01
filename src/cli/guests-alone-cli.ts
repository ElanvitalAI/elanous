import type { Command } from 'commander';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { guestsAloneRequested, setGuestsAlone } from '../device-door/alone.js';

export function registerGuestsAloneCommand(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('alone').description('Set unattended guest operation').argument('[state]', 'on, off, or status', 'on').action((state: string) => {
    try {
      const root = getElanousConfigDir();
      if (state === 'on' || state === 'off') setGuestsAlone(root, state === 'on');
      else if (state !== 'status') throw new Error('expected on, off, or status');
      console.log(guestsAloneRequested(root) ? 'alone: on' : 'alone: off');
    } catch (error) {
      console.error(`Could not set guests alone: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  });
}
