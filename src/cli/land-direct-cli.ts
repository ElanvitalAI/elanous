import { lastJsonObject } from '../graph-runner/runner-primitives.js';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { Command } from 'commander';
import { hqLocalHostName, readHqLease } from '../hq/hq.js';

type LeaseView = ReturnType<typeof readHqLease>;
type DirectInput = { pr: string; head: string; reason: string; extra?: string; batchReceipt?: string };

/** The graph remains the sole authority for the land gates, rights, and merge lock. */
export function directLand(input: DirectInput, deps: {
  lease: () => LeaseView;
  host: () => string;
  run: (input: Record<string, string>, launchKey: string) => number;
}): { ok: boolean; message: string } {
  if (!/^[1-9][0-9]*$/.test(input.pr) || !/^[a-f0-9]{40}$/i.test(input.head) || !input.reason.trim())
    return { ok: false, message: 'land direct: requires PR number, 40-character head, and reason' };
  const { record, expired } = deps.lease();
  if (!record || expired !== false)
    return { ok: false, message: 'land direct: no valid HQ lease holder; acquire/renew the lease before landing' };
  if (record.holder !== deps.host())
    return { ok: false, message: `land direct: lease held by ${record.holder} (generation ${record.generation}); run this command on ${record.holder}` };
  const payload = { pr: input.pr, head: input.head, reason: input.reason, extra: input.extra ?? '', batch_receipt: input.batchReceipt ?? '' };
  // A train receipt names one built train commit: a re-boarded car (new train) is a new launch — the same key would replay the
  // earlier failed run (rc 1) forever. Without a receipt the PR/head key stays idempotent.
  const receipt = (input.batchReceipt ?? '').split('/').pop()?.replace(/\.json$/, '') ?? '';
  const key = `land-direct:${input.pr}:${input.head.toLowerCase()}${/^[A-Za-z0-9._-]{1,64}$/.test(receipt) ? `:${receipt}` : ''}`;
  const rc = deps.run(payload, key);
  return { ok: rc === 0, message: rc === 0 ? `land direct: graph finished for #${input.pr} (${key})` : `land direct: graph stopped (rc=${rc})` };
}

/** graph run prints only a path by default. Forward the failed guard's own evidence to the train. */
export function directGuardOutput(nodes: readonly { nodeId: string; output?: unknown }[]): string {
  const result = [...nodes].reverse().map(n => lastJsonObject(n.output)).find(r => r?.outcome === 'fail');
  if (!result?.guard) return '';
  return [result.stdoutTail, result.stderrTail].filter(Boolean).join('\n');
}

export function registerLandDirectCommand(land: Command): void {
  land.command('direct')
    .description('Land on the valid HQ lease holder through the existing guarded direct-land graph')
    .requiredOption('--pr <number>', 'PR number')
    .requiredOption('--head <sha>', 'Pinned 40-character PR head')
    .requiredOption('--reason <text>', 'Reason for direct land')
    .option('--extra <path>', 'Additional evidence path')
    .option('--batch-receipt <path>', 'Batch receipt path')
    .action((opts: DirectInput) => {
      try {
        const result = directLand(opts, {
          lease: () => readHqLease(), host: () => hqLocalHostName(),
          run: (input, key) => {
            const graph = join(import.meta.dir, '../../graphs/ops/direct-land.yaml');
            const child = spawnSync(process.execPath, [process.argv[1]!, 'graph', 'run', graph, '--input', JSON.stringify(input), '--launch-key', key, '--json'],
              { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] });
            if (child.error) throw child.error;
            const state = lastJsonObject(child.stdout);
            if (Array.isArray(state?.nodes)) {
              console.log(`${state.graphId} ${state.runId}: ${state.status}`);
              const evidence = directGuardOutput(state.nodes);
              if (evidence) console.error(evidence);
            }
            return child.status ?? 1;
          },
        });
        (result.ok ? console.log : console.error)(result.message);
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        console.error(`land direct: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
}
