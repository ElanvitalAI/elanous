// CLI `eln goal prove` — thin door into `prove-impl@1` (GOAL-CONTRACT §4.2).
// Modules load inside the action so root CLI startup stays fast.
import type { Command } from 'commander';

export function registerGoalCommands(program: Command): void {
  const goal = program.command('goal').description('Goal contract verification and proof ledger commands');

  goal.command('prove')
    .description('Run prove-impl@1 (scene-author -> prove -> branch) and record kind=proof receipt keyed by ownDiffId')
    .option('--contract <file>', 'Path to goal or contract markdown/yaml file')
    .option('--cell <id>', 'Release checklist cell id')
    .option('--cwd <dir>', 'Working directory (git repo/worktree)', process.cwd())
    .option('--pr <number>', 'PR number to bind proof receipt')
    .option('--diff <ref>', 'Base ref or own diff selector')
    .option('--ledger <path>', 'Override receipts.jsonl ledger path')
    .option('--json', 'Output JSON result')
    .action(async (opts: { contract?: string; cell?: string; cwd: string; pr?: string; diff?: string; ledger?: string; json?: boolean }) => {
      try {
        let goalFile = opts.contract;
        if (!goalFile && opts.cell) {
          const { listChecklist } = await import('../release-loop/checklist.js');
          const { boardVersion } = await import('../release-loop/board-version.js');
          const { effectiveStateRoot } = await import('../instance/resolve.js');
          const root = effectiveStateRoot();
          const item = listChecklist(boardVersion(), root).items.find((i) => i.id === opts.cell);
          if (!item) {
            const msg = `goal prove: cell not found: ${opts.cell}`;
            if (opts.json) console.log(JSON.stringify({ ok: false, outcome: 'failed', reason: msg }));
            else console.error(msg);
            process.exitCode = 2;
            return;
          }
          const ref = item.refs?.find((r: string) => r.endsWith('.md'));
          if (!ref) {
            const msg = `goal prove: cell ${opts.cell} has no goal file reference`;
            if (opts.json) console.log(JSON.stringify({ ok: false, outcome: 'failed', reason: msg }));
            else console.error(msg);
            process.exitCode = 2;
            return;
          }
          goalFile = ref;
        }
        if (!goalFile) {
          const msg = 'goal prove: --contract <file> or --cell <id> is required';
          if (opts.json) console.log(JSON.stringify({ ok: false, outcome: 'failed', reason: msg }));
          else console.error(msg);
          process.exitCode = 2;
          return;
        }

        let pr: number | null = null;
        if (opts.pr !== undefined) {
          if (!/^[1-9]\d*$/u.test(opts.pr)) {
            const msg = `goal prove: --pr must be a positive integer: ${opts.pr}`;
            if (opts.json) console.log(JSON.stringify({ ok: false, outcome: 'failed', reason: msg }));
            else console.error(msg);
            process.exitCode = 2;
            return;
          }
          pr = Number(opts.pr);
        }

        const { runProveImpl } = await import('../kit/goal-contract/prove.js');
        const res = await runProveImpl({
          goalFile,
          cwd: opts.cwd,
          pr,
          ...(opts.ledger ? { ledgerPath: opts.ledger } : {}),
          ...(opts.diff && opts.diff !== 'own' ? { base: opts.diff } : {}),
        });

        if (opts.json) console.log(JSON.stringify(res));
        else console.log(`${res.outcome.toUpperCase()} odi=${res.odi ?? 'none'} reused=${res.reused} receipt=${res.receiptId ?? 'none'}${res.reason ? ` · ${res.reason}` : ''}`);
        process.exitCode = res.outcome === 'ready' ? 0 : res.outcome === 'implement' ? 1 : 2;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (opts.json) console.log(JSON.stringify({ ok: false, outcome: 'failed', reason: msg }));
        else console.error(`goal prove: ${msg}`);
        process.exitCode = 2;
      }
    });
}
