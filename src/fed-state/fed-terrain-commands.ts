import type { Command } from 'commander';

export function registerFedTerrainCommands(fedCmd: Command): void {
  // COORD-COUNCIL-TERRAIN-SIM: the pipeline terrain map (stage × signal × owner × door × reader) ⊕ the stage pressure — read only
  fedCmd.command('terrain').description('Pipeline terrain map (stages · signals · owners · doors · readers · reds · orphan signals) ⊕ stage pressure against the target in force')
    .option('--json', 'JSON output').option('--write', 'keep the snapshot at <stateRoot>/cos/council/terrain.json').option('--static', 'policies only (no live ledgers)')
    .action(async (opts: { json?: boolean; write?: boolean; static?: boolean }) => { process.exitCode = await (await import('../coordination/terrain-cli.js')).runFedTerrainCli(opts); });
}
