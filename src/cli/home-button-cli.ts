import type { Command } from 'commander';
import { saveHomeButton } from '../home/button.js';

export function registerHomeButtonCommands(home: Command): void {
  home.command('button <place>')
    .description('Configure a wall button at a place')
    .requiredOption('--press <sentence>', 'Sentence for a press')
    .requiredOption('--hold <action>', 'Action for a long press (pause)')
    .action((place: string, options: { press: string; hold: string }) => {
      if (options.hold !== 'pause') throw new Error('Only --hold pause is supported.');
      saveHomeButton({ place, press: options.press, hold: 'pause' });
      console.log('Button configuration saved.');
    });
}
