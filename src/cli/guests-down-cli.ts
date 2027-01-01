import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { ExecRequestStore } from '../exec-requests/store.js';
import { guestRequest, isTakenDown, takeDown } from '../device-door/taken-down.js';

export function registerGuestsDownCommands(program: Command): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('down').description('Take the newest guest result down, or restore it').option('--back', 'restore the newest taken-down result').action((opts: { back?: boolean }) => {
    const root = effectiveInstanceRoot(), store = new ExecRequestStore(root);
    const w = store.list().find((item) => guestRequest(item) && (opts.back || item.status === 'done' || item.status === 'failed') && isTakenDown(root, item.id) === !!opts.back);
    if (!w || !takeDown(root, store, w.id, !opts.back)) { console.error('No matching guest result.'); process.exitCode = 1; return; }
    console.log(opts.back ? 'Restored.' : 'Taken down.');
  });
}
