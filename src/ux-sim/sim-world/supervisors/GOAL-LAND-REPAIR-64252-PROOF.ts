import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { registerWinOfficeMemberCommands } from '../../../cli/win-office-member-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64252-PROOF',
  title: 'Merged win-office and win-office-member CLI commands register once without duplicate add',
  async run(ctx) {
    // 1. Real win-office CLI registration runs idempotently when invoked twice on the same program.
    const program = new Command('elanous');
    registerWinOfficeCommands(program);
    registerWinOfficeCommands(program);
    const office = program.commands
      .find(command => command.name() === 'win')
      ?.commands.find(command => command.name() === 'office');
    if (!office) {
      return simWorldFailure('Missing win office command', 'win office command was not registered');
    }
    const officeNames = office.commands.map(command => command.name());
    const expectedOrder = ['remove', 'replace', 'reset', 'up', 'down', 'status', 'add'];
    if (JSON.stringify(officeNames) !== JSON.stringify(expectedOrder)) {
      return simWorldFailure('Win office command registration mismatch', JSON.stringify(officeNames));
    }

    // 2. Member registrar registers remove and replace only, leaving add to win-office-cli.
    const standaloneOffice = new Command('office');
    registerWinOfficeMemberCommands(standaloneOffice);
    const memberNames = standaloneOffice.commands.map(command => command.name());
    if (JSON.stringify(memberNames) !== JSON.stringify(['remove', 'replace'])) {
      return simWorldFailure('Win office member command mismatch', JSON.stringify(memberNames));
    }

    ctx.recorder.event('land-repair-64252', { officeNames, memberNames });
    return { ok: true };
  },
}];
