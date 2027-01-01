// GOAL-SHARED-RED-4AC1B1FF1FE065020F88C0B0-PROOF — Office registers add once alongside member commands
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { registerWinOfficeMemberCommands } from '../../../cli/win-office-member-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-4AC1B1FF1FE065020F88C0B0-PROOF',
    title: 'Office registers add once alongside member commands',
    async run(ctx) {
      const program = new Command('elanous');
      registerWinOfficeCommands(program);
      registerWinOfficeCommands(program);

      const win = program.commands.find(command => command.name() === 'win');
      const office = win?.commands.find(command => command.name() === 'office');
      if (!office) {
        return simWorldFailure('Missing win office command', 'win office command was not registered');
      }

      const officeNames = office.commands.map(command => command.name());
      if (officeNames.filter(name => name === 'add').length !== 1) {
        return simWorldFailure('Duplicate or missing office add command', JSON.stringify(officeNames));
      }

      const expectedSorted = ['add', 'down', 'remove', 'replace', 'reset', 'status', 'up'];
      if (JSON.stringify([...officeNames].sort()) !== JSON.stringify(expectedSorted)) {
        return simWorldFailure('Win office member command mismatch', JSON.stringify(officeNames));
      }

      const standaloneOffice = new Command('office');
      registerWinOfficeMemberCommands(standaloneOffice);
      const memberNames = standaloneOffice.commands.map(command => command.name());
      if (JSON.stringify(memberNames) !== JSON.stringify(['remove', 'replace'])) {
        return simWorldFailure('Win office member registrar mismatch', JSON.stringify(memberNames));
      }

      const clone = win?.commands.find(command => command.name() === 'clone');
      const cloneRun = clone?.commands.find(command => command.name() === 'run');
      const clones = win?.commands.find(command => command.name() === 'clones');
      if (!cloneRun || !clones) {
        return simWorldFailure('Missing sibling win commands', JSON.stringify({ hasCloneRun: Boolean(cloneRun), hasClones: Boolean(clones) }));
      }

      ctx.recorder.event('office.add.registration', { officeNames, memberNames });
      return { ok: true };
    },
  },
];
