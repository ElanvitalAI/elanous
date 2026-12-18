import type { Command } from 'commander';

export function registerWorldPhaseCommands(phaseCmd: Command): void {
  phaseCmd.description('World phase fact (world.phase · graphs/policies/world-phase.yaml) — the rail gate reads it');
  phaseCmd.command('set [phase]').description('Write the world.phase fact (land-flood|dev-normal|hard-rehearsal|gate-window|publish) · --default = default_phase')
    .option('--default', 'write world-phase.yaml default_phase').option('--source <who>', 'writer (default ELANOUS_ACTOR · ELANOUS_TRACK)').option('--ref <ref>', 'reference (release · run id)')
    .action(async (phase: string | undefined, opts: { default?: boolean; source?: string; ref?: string }) => { process.exitCode = (await import('../world-phase/phase-cli.js')).runFedPhaseSet(phase, opts); });
  phaseCmd.command('show').description('The world.phase fact and the rail verdict it gives').option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => { process.exitCode = (await import('../world-phase/phase-cli.js')).runFedPhaseShow(opts); });
}
