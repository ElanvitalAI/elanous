import type { Command } from 'commander';
import { liveOfficeDeps, runOffice, type OfficeDeps } from '../land-graph/win-office.js';
export function registerWinOfficeCommands(program: Command, deps: (carrier: string) => Promise<OfficeDeps> = liveOfficeDeps) {
  const win = program.commands.find(c => c.name() === 'win') ?? program.command('win');
  const office = win.command('office').description('Manage a linked-clone Windows test office');
  for (const action of ['up', 'down', 'status']) {
    const command = office.command(action).requiredOption('--carrier <host>', 'Carrier from world facts');
    if (action === 'up') command.requiredOption('--n <count>', 'Number of members (policy bounded)');
    command.action(async opts => {
      // Own process: without this sink win.office/journal reaches only the file trail, never `elanous logs`.
      // Logging must never stop `down` from removing clones: a load or registration failure is one stderr line.
      try { await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('cli'); }
      catch (error) { console.error(`win office: log store unavailable, continuing (${error instanceof Error ? error.message : String(error)})`); }
      const result = await runOffice(action, opts.carrier, opts.n === undefined ? undefined : Number(opts.n), await deps(opts.carrier));
      console.log(JSON.stringify(result));
      if (result.members.some(m => m.error) || ('states' in result && result.states.some(s => s.state === 'unknown'))) process.exitCode = 1;
    });
  }
}
