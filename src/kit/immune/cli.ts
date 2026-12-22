import type { Command } from 'commander';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { readDetectionKpi } from './detection-kpi.js';

export function registerImmuneCommands(program: Command): void {
  program.command('immune').description('Immune system observations')
    .command('kpi').description('Detection latency from retained chaos drill evidence (detection time minus injection time)')
    .option('--json', 'JSON evidence and latency statistics, separated by universe')
    .action((opts: { json?: boolean }) => {
      const report = readDetectionKpi(elanousStateRoot());
      if (opts.json) { console.log(JSON.stringify(report, null, 2)); return; }
      console.log('Immune detection latency (ms; retained drill ledger; nearest-rank percentiles)');
      for (const r of report.universes) console.log(`${r.universe}: ${r.detected}/${r.injections} detected, ${r.undetected} undetected, ${r.invalid} invalid; p50=${r.p50Ms ?? 'unmeasured'} p95=${r.p95Ms ?? 'unmeasured'} max=${r.maxMs ?? 'unmeasured'}`);
      console.log(`Orphan detections: ${report.orphanDetections}`);
    });
}
