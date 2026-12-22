// CLI-SPAWN-LIGHT — the fed-state ledger verbs (record · kpi · show · backfill · health) registered from one place, so the full
// command tree (src/index.ts) and the light lane (src/light-cli.ts route `fed`) share the door. `fed kpi` / `fed record` are
// called by supervisors and scripts on a short cadence; the full tree costs ~3,960 modules · ~2.5 CPU-s per call, these
// verbs need only src/fed-state (~250 modules · ~0.15 CPU-s).
import type { Command } from 'commander';
import { registerFedHealthCommands } from './fed-health-commands.js';
import { registerFedTerrainCommands } from './fed-terrain-commands.js';
import { registerWorldPhaseCommands } from './world-phase-commands.js';

export { registerWorldPhaseCommands };

export function registerFedLedgerCommands(fedCmd: Command): void {
  fedCmd.command('record <type>').description('Append one typed fact (land|green|cell|hand|judge|slot|mail|turn|beat|phase|steward|work) — fail-open, for scripts')
    .option('--seat <seat>').option('--cell <id>').option('--state <s>').option('--from <seat>').option('--to <seat>').option('--kind <k>').option('--ref <ref>')
    .option('--work-ready', 'hand idle with READY work waiting').option('--at <iso>', 'fact time (default now)').option('--source <id>')
    .action(async (type: string, opts: Record<string, string | boolean | undefined>) => {
      process.exitCode = (await import('./fed-cli.js')).runFedRecordCli(type, opts as never);
    });
  fedCmd.command('kpi').description('The four federation KPIs: idle-with-work hands · landed/h · OP inbound/h · % OP turns opened by mail (+aux)')
    .option('--section <section>', 'KPI section: fleet (trailing 24h)')
    .option('--window <w>', '30m · 1h · 1d', '1h').option('--json', 'JSON output').option('--advanced', 'git ⊕ live board walk (heavy · single flight · cached); default = light (no git)')
    .action(async (opts: { window?: string; json?: boolean; advanced?: boolean; section?: string }) => { process.exitCode = await (await import('./fed-cli.js')).runFedKpiCli(opts); });
  registerFedTerrainCommands(fedCmd);
  // CORE4-COUNCIL-WHOLE-BOARD: the whole board (board@1) — one read for OP · COS · GUARDIAN · TC (read only · --write keeps snapshot ⊕ cards)
  fedCmd.command('board').description('Whole board (board@1): stage demand/supply/cap/run/block ⊕ host ledgers side by side ⊕ lease/spot decisions ⊕ Rx owners ⊕ KPI tree ⊕ contradictions ⊕ bottleneck (re-read when contradictions appear)')
    .option('--json', 'JSON output').option('--write', 'keep <stateRoot>/cos/board/board.json ⊕ the core four board cards')
    .action(async (opts: { json?: boolean; write?: boolean }) => { process.exitCode = await (await import('../coordination/board-cli.js')).runFedBoardCli(opts); });
  fedCmd.command('show <id>').description('Latest facts for a cell or seat').option('--limit <n>', 'rows', '20').option('--json', 'JSON output')
    .action(async (id: string, opts: { limit?: string; json?: boolean }) => { process.exitCode = (await import('./fed-cli.js')).runFedShowCli(id, opts); });
  registerWorldPhaseCommands(fedCmd.command('phase'));
  fedCmd.command('backfill').description('Backfill mail posts (msg store) and lands (origin/main «(#N)») for a window — idempotent').option('--window <w>', 'lookback', '24h').option('--repo <dir>', 'git repo for lands').option('--dry-run')
    .action(async (opts: { window?: string; repo?: string; dryRun?: boolean }) => { process.exitCode = await (await import('./fed-cli.js')).runFedBackfillCli(opts); });
  registerFedHealthCommands(fedCmd);
}
