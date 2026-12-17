// CLI-SPAWN-LIGHT — the fed-state ledger verbs (record · kpi · show · backfill · health) registered from one place, so the full
// command tree (src/index.ts) and the light lane (src/light-cli.ts route `fed`) share the door. `fed kpi` / `fed record` are
// called by supervisors and scripts on a short cadence; the full tree costs ~3,960 modules · ~2.5 CPU-s per call, these
// verbs need only src/fed-state (~250 modules · ~0.15 CPU-s).
import type { Command } from 'commander';

export function registerFedLedgerCommands(fedCmd: Command): void {
  fedCmd.command('record <type>').description('Append one typed fact (land|green|cell|hand|judge|slot|mail|turn|beat|phase|steward|work) — fail-open, for scripts')
    .option('--seat <seat>').option('--cell <id>').option('--state <s>').option('--from <seat>').option('--to <seat>').option('--kind <k>').option('--ref <ref>')
    .option('--work-ready', 'hand idle with READY work waiting').option('--at <iso>', 'fact time (default now)').option('--source <id>')
    .action(async (type: string, opts: Record<string, string | boolean | undefined>) => {
      process.exitCode = (await import('./fed-cli.js')).runFedRecordCli(type, opts as never);
    });
  fedCmd.command('kpi').description('The four federation KPIs: idle-with-work hands · landed/h · OP inbound/h · % OP turns opened by mail (+aux)')
    .option('--window <w>', '30m · 1h · 1d', '1h').option('--json', 'JSON output').option('--advanced', 'git ⊕ live board walk (heavy · single flight · cached); default = light (no git)')
    .action(async (opts: { window?: string; json?: boolean; advanced?: boolean }) => { process.exitCode = await (await import('./fed-cli.js')).runFedKpiCli(opts); });
  // COORD-COUNCIL-TERRAIN-SIM: the pipeline terrain map (stage × signal × owner × door × reader) ⊕ the stage pressure — read only
  fedCmd.command('terrain').description('Pipeline terrain map (stages · signals · owners · doors · readers · reds · orphan signals) ⊕ stage pressure against the target in force')
    .option('--json', 'JSON output').option('--write', 'keep the snapshot at <stateRoot>/cos/council/terrain.json').option('--static', 'policies only (no live ledgers)')
    .action(async (opts: { json?: boolean; write?: boolean; static?: boolean }) => { process.exitCode = await (await import('../coordination/terrain-cli.js')).runFedTerrainCli(opts); });
  fedCmd.command('show <id>').description('Latest facts for a cell or seat').option('--limit <n>', 'rows', '20').option('--json', 'JSON output')
    .action(async (id: string, opts: { limit?: string; json?: boolean }) => { process.exitCode = (await import('./fed-cli.js')).runFedShowCli(id, opts); });
  registerWorldPhaseCommands(fedCmd.command('phase'));
  fedCmd.command('backfill').description('Backfill mail posts (msg store) and lands (origin/main «(#N)») for a window — idempotent').option('--window <w>', 'lookback', '24h').option('--repo <dir>', 'git repo for lands').option('--dry-run')
    .action(async (opts: { window?: string; repo?: string; dryRun?: boolean }) => { process.exitCode = await (await import('./fed-cli.js')).runFedBackfillCli(opts); });
  // FED-HEALTH-JOINT-LEDGER (대표 12-13 08:2x): the OP ⊕ GUARDIAN joint health ledger — Claude OP reads `tail` at every :13 audit
  const health = fedCmd.command('health').description('OP ⊕ GUARDIAN joint federation health ledger (elan/organs/fed-health-sweep/joint.jsonl): tail · post · telegram');
  health.command('tail').description('Recent health rows (observe · diagnose · prescribe · verify · escalate · report · request) with one summary line')
    .option('--since <w>', '30m · 2h · 1d', '60m').option('--limit <n>', 'rows', '30').option('--kind <k>').option('--class <c>').option('--severity <p>').option('--json')
    .action(async (opts: Record<string, string | boolean | undefined>) => { process.exitCode = (await import('./fed-health-cli.js')).runFedHealthTailCli(opts as never); });
  health.command('post <kind>').description('Write one row (the one door · GUARDIAN↔OP 공문 · HOURLY-HEAL) — prescribe/escalate/request also mail `--to` (never folded by the COS door)')
    .option('--from <seat>').option('--to <seat>').option('--subject <key>').option('--body <text>').option('--class <c>').option('--severity <p>')
    .option('--owner <seat>').option('--due <iso|30m>').option('--parent <id>').option('--verdict <v>', 'pass|fail|pending').option('--metric <m>', 'name=value[/target][ unit]')
    .option('--ref <ref...>').option('--id <id>', 'fixed row id (idempotent re-post)').option('--json')
    .action(async (kind: string, opts: Record<string, unknown>) => { process.exitCode = (await import('./fed-health-cli.js')).runFedHealthPostCli(kind, opts as never); });
  health.command('telegram').description('Send the P0 fold card (one per fold_min) · --dry-run prints it').option('--dry-run')
    .action(async (opts: { dryRun?: boolean }) => { process.exitCode = await (await import('./fed-health-cli.js')).runFedHealthTelegramCli(opts); });
}

export function registerWorldPhaseCommands(phaseCmd: Command): void {
  phaseCmd.description('World phase fact (world.phase · graphs/policies/world-phase.yaml) — the rail gate reads it');
  phaseCmd.command('set [phase]').description('Write the world.phase fact (land-flood|dev-normal|hard-rehearsal|gate-window|publish) · --default = default_phase')
    .option('--default', 'write world-phase.yaml default_phase').option('--source <who>', 'writer (default ELANOUS_ACTOR · ELANOUS_TRACK)').option('--ref <ref>', 'reference (release · run id)')
    .action(async (phase: string | undefined, opts: { default?: boolean; source?: string; ref?: string }) => { process.exitCode = (await import('../world-phase/phase-cli.js')).runFedPhaseSet(phase, opts); });
  phaseCmd.command('show').description('The world.phase fact and the rail verdict it gives').option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => { process.exitCode = (await import('../world-phase/phase-cli.js')).runFedPhaseShow(opts); });
}
