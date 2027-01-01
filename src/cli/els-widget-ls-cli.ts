import type { Command } from 'commander';
import { widgetListing } from '../els/widget-registry.js';

/** Light registrar for `elanous side widget ls` (avoids importing all of els-cli.ts). */
export function registerElsWidgetLsCommand(parent: Command): void {
  const widget = parent.command('widget').description('Read-only board widgets as tabs: add <name> [--ws W] · ls');
  widget.command('ls').description('List the board widgets (name · ready/unavailable · what it shows)')
    .action(() => {
      process.stdout.write(`${widgetListing(process.env)}\n`);
    });
}
