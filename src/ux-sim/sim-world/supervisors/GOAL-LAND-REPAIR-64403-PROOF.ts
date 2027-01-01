import { Command } from 'commander';
import { registerHomeCommands } from '../../../cli/home-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as televisionScenes } from './TELEVISIONS-TURN-ON-TOGETHER.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64403-PROOF',
  title: 'Television commands and main shortcut guest support coexist',
  async run(ctx) {
    const program = new Command();
    registerHomeCommands(program, undefined, {}, 'darwin');
    const home = program.commands.find(command => command.name() === 'home');
    const tv = home?.commands.find(command => command.name() === 'tv');
    const shortcut = home?.commands.find(command => command.name() === 'shortcut');
    if (!tv?.commands.some(command => command.name() === 'on') || !tv.commands.some(command => command.name() === 'add')) return simWorldFailure('Television commands are missing.');
    if (!shortcut?.commands.find(command => command.name() === 'allow')?.options.some(option => option.long === '--guests')) return simWorldFailure('Main shortcut guest support is missing.');
    return televisionScenes[0]!.run(ctx);
  },
}];
