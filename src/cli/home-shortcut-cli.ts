import type { Command } from 'commander';
import { allowHomeShortcut, forgetHomeShortcut, listHomeShortcuts } from '../home/shortcut.js';

/** Manage only the host's list; this command never creates or changes a macOS shortcut. */
export function registerHomeShortcutCommands(home: Command, platform: NodeJS.Platform = process.platform): void {
  const shortcut = home.command('shortcut').description('Host-created macOS shortcuts').action(() => {
    console.log(platform === 'darwin' ? 'Use allow, list, or forget to manage home shortcuts.' : 'Home shortcuts need a Mac.');
  });
  shortcut.command('allow <name>').description('Allow an exact shortcut name for exact phrases')
    .requiredOption('--says <phrases>', 'Comma-separated exact phrases')
    .option('--guests', 'Also allow guests to request this shortcut')
    .action((name: string, options: { says: string; guests?: boolean }) => {
      allowHomeShortcut({ name, phrases: options.says.split(',').map(s => s.trim()), guests: options.guests === true });
      console.log('Shortcut added to the host list.');
    });
  shortcut.command('list').description('List host-allowed shortcuts').action(() => {
    for (const entry of listHomeShortcuts()) console.log(JSON.stringify(entry));
  });
  shortcut.command('forget <name>').description('Remove a shortcut from the host list').action((name: string) => {
    forgetHomeShortcut(name); console.log('Shortcut removed from the host list.');
  });
}
