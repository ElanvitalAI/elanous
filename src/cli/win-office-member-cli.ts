import type { Command } from 'commander';
import { liveOfficeDeps } from '../land-graph/win-office.js';
import { runOfficeMember, type OfficeMemberAction, type OfficeMemberDeps } from '../land-graph/office-member.js';

export function registerWinOfficeMemberCommands(
  office: Command,
  deps: (carrier: string) => Promise<OfficeMemberDeps> = liveOfficeDeps,
) {
  const exec = async (action: OfficeMemberAction, carrier: string, target: string | undefined, now: boolean) => {
    try { await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('cli'); }
    catch (error) { console.error(`win office: log store unavailable, continuing (${error instanceof Error ? error.message : String(error)})`); }
    const controller = new AbortController();
    const detachInterrupt = () => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    };
    // The first signal requests a journal-safe stop; a second retains the process's normal termination behavior.
    const interrupt = () => {
      detachInterrupt();
      controller.abort();
    };
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      const officeDeps = await deps(carrier);
      const signal = officeDeps.signal ? AbortSignal.any([controller.signal, officeDeps.signal]) : controller.signal;
      const result = await runOfficeMember(action, carrier, target, now, { ...officeDeps, signal });
      console.log(JSON.stringify(result));
      if (result.members.some(m => m.error)) process.exitCode = 1;
    } finally {
      detachInterrupt();
    }
  };
  // The office registrar owns `add`; registering it here as well would start a duplicate command. It also cleans up after an interrupted add: one name, one command.
  office.command('remove <member>')
    .requiredOption('--carrier <host>', 'Carrier from world facts')
    .option('--now', 'Hand in-flight part back to the line instead of waiting')
    .action(async (member: string, opts) => { await exec('remove', opts.carrier, member, Boolean(opts.now)); });
  office.command('replace <member>')
    .requiredOption('--carrier <host>', 'Carrier from world facts')
    .action(async (member: string, opts) => { await exec('replace', opts.carrier, member, false); });
}
