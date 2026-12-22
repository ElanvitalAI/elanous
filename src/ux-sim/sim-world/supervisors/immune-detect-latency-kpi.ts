import { join } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import type { readDetectionKpi } from '../../../kit/immune/detection-kpi.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export async function proveDetectionKpi(root: string) {
  const catalog = loadChaosCatalog();
  const monkey = catalog.monkeys.find(m => m.door === 'trigger-tick-lock');
  if (!monkey) throw new Error('No tick-holder drill in policy');
  await runDrill(catalog, monkey.id, { root, universe: 'test', now: new Date('2026-12-21T00:00:00Z') });
  const result = await simCli(['immune', 'kpi', '--json'], {
    mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['immune', 'kpi']], timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) throw new Error(`immune kpi failed: ${result.stderr}`);
  const report = JSON.parse(result.stdout) as ReturnType<typeof readDetectionKpi>;
  const measured = report.universes.find(r => r.universe === 'test');
  const expectedCount = catalog.policy.reinject ? 2 : 1;
  const expectedLatency = catalog.policy.tickMin * 60_000;
  const ok = measured?.injections === expectedCount && measured.detected === expectedCount
    && measured.p50Ms === expectedLatency && measured.p95Ms === expectedLatency
    && report.samples.every(s => s.latencyMs === expectedLatency)
    && report.universes.filter(r => r.universe !== 'test').every(r => r.injections === 0 && r.p50Ms === null);
  return { ok, report };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-DETECT-LATENCY-KPI-PROOF',
  title: 'Real tick-holder detection to immune KPI CLI, including reinjection',
  async run(ctx) {
    const proof = await proveDetectionKpi(join(ctx.universeRoot, 'detection-kpi'));
    ctx.recorder.event('immune-detection-kpi', proof.report);
    return proof.ok ? { ok: true } : { ok: false, reason: 'detection-latency-mismatch', diff: JSON.stringify(proof.report) };
  },
}];
