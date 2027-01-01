import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { keepDrawing } from '../device-door/kept-drawings.js';

export function registerGuestsKeepCommand(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('keep').description('Keep a displayed guest drawing, after asking the guest').argument('<request-id>').option('--guest-agreed', 'the guest agreed to keeping this drawing').action((id: string, options: { guestAgreed?: boolean }) => {
    try { console.log(keepDrawing(effectiveInstanceRoot(), id, options.guestAgreed === true)); }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
  });
}
