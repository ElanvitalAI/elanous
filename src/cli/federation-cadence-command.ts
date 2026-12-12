import type { Command } from 'commander';

export function registerFederationCadence(fed: Command): void {
  fed.command('cadence').description('1-hour cadence compliance (graphs/policies/fed-cadence.yaml): coordinator report arrival · 4-line format · COS brief · OP bulletin · OP inbound/h — read-only')
    .option('--hours <n>', 'hours of ledger to score', '24')
    .option('--json', 'the full report as JSON')
    .option('--line', 'the one fed-board line only')
    .option('--db <path>', 'msg ledger file (default: this host\'s state root — on a remote hand the real ledger is on HQ)')
    .action(async (opts: { hours: string; json?: boolean; line?: boolean; db?: string }) => {
      try {
        const hours = Number(opts.hours);
        if (!(hours > 0 && hours <= 24 * 7)) throw new Error('--hours: 1..168');
        const { liveCadence } = await import('../kit/fed-cadence/live.js');
        const { cadenceLine } = await import('../kit/fed-cadence/index.js');
        const { policy, report } = liveCadence(hours, Date.now(), opts.db);
        if (opts.json) { console.log(JSON.stringify({ ...report, line: cadenceLine(report, policy) }, null, 2)); return; }
        console.log(cadenceLine(report, policy));
        if (opts.line) return;
        for (const a of report.alerts.slice(-20)) console.log(`  ⚠ ${a}`);
        if (report.whyCard.length) { console.log('COS «왜?» 카드:'); for (const w of report.whyCard.slice(-10)) console.log(`  ❓ ${w}`); }
      } catch (e) { console.error(`federation cadence: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
