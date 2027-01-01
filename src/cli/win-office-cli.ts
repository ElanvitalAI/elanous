import type { Command } from 'commander';
import { clonePlacesPolicyPath, liveOfficeDeps, runOffice, type OfficeDeps } from '../land-graph/win-office.js';
import { inspectPlaces } from '../land-graph/clone-places.js';
import { liveResetDeps, resetOfficeMembers, type ResetDeps } from '../land-graph/member-reset.js';
import { registerWinCloneCommand } from './win-clone-cli.js';
import { registerWinClonesCommand } from './win-clones-cli.js';
import { registerWinOfficeMemberCommands } from './win-office-member-cli.js';
import { registerWinOfficeRunCommand } from './win-office-run-cli.js';
import type { OfficeParallelsHostOptions } from '../rtcu/office-parallels-host.js';
import type { PrlRun } from '../land-graph/win-scenario-prlctl-transport.js';
const registeredPrograms = new WeakSet<Command>();

export function registerWinOfficeCommands(program: Command, deps: (carrier: string) => Promise<OfficeDeps> = liveOfficeDeps,
  clonesRun?: PrlRun, resetDeps: (carrier: string, office: OfficeDeps) => ResetDeps = liveResetDeps,
  placesPath?: string, runHostOptions?: OfficeParallelsHostOptions) {
  if (registeredPrograms.has(program)) return;
  const win = program.commands.find(c => c.name() === 'win') ?? program.command('win');
  registerWinClonesCommand(win, clonesRun);
  registerWinCloneCommand(win, clonesRun);
  win.command('places').description('Show recorded clone memory claims and the waiting line')
    .action(async () => console.log(JSON.stringify(await inspectPlaces(placesPath ?? clonePlacesPolicyPath()))));
  const office = win.command('office').description('Manage a linked-clone Windows test office');
  registerWinOfficeMemberCommands(office, deps);
  registerWinOfficeRunCommand(office, deps, runHostOptions);
  office.command('reset').requiredOption('--carrier <host>', 'Carrier from world facts')
    .requiredOption('--member <name>', 'Office member name or all')
    .action(async opts => {
      const officeDeps = await deps(opts.carrier);
      const result = await resetOfficeMembers(opts.carrier, opts.member, resetDeps(opts.carrier, officeDeps));
      console.log(JSON.stringify(result));
      if (result.members.some(member => !member.ok)) process.exitCode = 1;
    });
  for (const action of ['up', 'down', 'status', 'add']) {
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
  registeredPrograms.add(program);
}
