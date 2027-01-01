import type { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { liveLookDeps, lookOffice, type LookDeps } from '../land-graph/office-look.js';

export function registerWinOfficeLookCommands(
  program: Command,
  deps: (carrier: string) => Promise<LookDeps> = liveLookDeps,
) {
  const win = program.commands.find(c => c.name() === 'win') ?? program.command('win');
  const office = win.commands.find(c => c.name() === 'office') ?? win.command('office');
  office.command('look')
    .description('Capture a grid PNG of all Windows office member screens')
    .requiredOption('--carrier <host>', 'Carrier from world facts')
    .option('--out <path>', 'Write the grid PNG to this path')
    .option('--json', 'Print JSON summary instead of only the file path')
    .action(async opts => {
      const lookDeps = await deps(opts.carrier);
      const result = await lookOffice(opts.carrier, lookDeps);
      const stamp = result.capturedAt.replace(/[:.]/gu, '-');
      const file = resolve(opts.out ?? join(elanousStateRoot(), 'win-office', `look-${opts.carrier}-${stamp}.png`));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, result.gridPng, { mode: 0o600 });
      if (opts.json) {
        console.log(JSON.stringify({
          carrier: result.carrier,
          capturedAt: result.capturedAt,
          file,
          tiles: result.tiles.map(({ png, ...rest }) => ({ ...rest, captured: png !== null })),
        }));
      } else {
        console.log(file);
      }
    });
}
