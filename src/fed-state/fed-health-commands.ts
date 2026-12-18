import type { Command } from 'commander';

export function registerFedHealthCommands(fedCmd: Command): void {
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
