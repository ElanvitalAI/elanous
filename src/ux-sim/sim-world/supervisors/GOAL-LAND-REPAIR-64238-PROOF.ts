import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { simWorldScenarios as debate } from '../rooms/six-ways-bots-in-a-room-take-sides-rest-open.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64238-PROOF',
  title: 'Room debate and Windows office commands survive the landing together',
  async run(ctx) {
    const cli = new Command();
    registerWinOfficeCommands(cli);
    const win = cli.commands.find(command => command.name() === 'win');
    const office = win?.commands.find(command => command.name() === 'office');
    const names = office?.commands.map(command => command.name()).sort();
    if (JSON.stringify(names) !== JSON.stringify(['add', 'down', 'remove', 'replace', 'reset', 'run', 'status', 'up'])) {
      return simWorldFailure(`Office command registration differs: ${JSON.stringify(names)}`);
    }
    if (!win?.commands.find(command => command.name() === 'clone')?.commands.find(command => command.name() === 'run')) {
      return simWorldFailure('Windows clone run command is missing');
    }
    return debate[0]!.run(ctx);
  },
}];
