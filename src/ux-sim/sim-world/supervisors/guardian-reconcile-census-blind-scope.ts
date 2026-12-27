// Run the shipped graph with its real node implementations; fake only cloud and registry devices.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { debug } from '../../../debug/log.js';
import type { LogRecord } from '../../../mss/logging/record.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { reconcileStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import type { CloudCensus } from '../../../resource-ledger/host-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-RECONCILE-CENSUS-BLIND-SCOPE',
  title: 'Unavailable inventory-only clouds yield a done graph and one information event',
  async run(ctx) {
    const now = new Date();
    const census: CloudCensus = { instances: [], measured: ['aws', 'gcp'], unavailable: ['azure', 'runpod'] };
    const events: LogRecord[] = [];
    const unregister = debug.registerSink({ name: 'reconcile-census-scene', emit: r => {
      if (r.category === 'loop.guardian' && r.event === 'inventory-census-unavailable') events.push(r);
    } });
    try {
      const graph = resolve(import.meta.dir, '../../../../graphs/triggers/host-registry-reconcile.yaml');
      const result = await runGraph(graph, { quiet: true, deps: { root: ctx.universeRoot, runBash: async (body: string) => {
        let output: Record<string, unknown>;
        if (body.includes('host-reconcile.ts') && body.includes('reconcile')) {
          output = body.includes(' verify') ? verifyStep(ctx.universeRoot, now.getTime())
            : body.includes(' reconcile') ? await reconcileStep(ctx.universeRoot, { now, census: async () => census, facts: () => ({ active: [], retired: [] }), power: false })
            : { outcome: 'error', why: 'unexpected node' };
        } else output = { outcome: 'error', why: 'unexpected command' };
        return { stdout: `${JSON.stringify(output)}\n`, stderr: '', exitCode: 0 };
      } } });
      const inventory = JSON.parse(readFileSync(join(ctx.universeRoot, 'host-registry/reconcile/inventory.json'), 'utf8'));
      const observed = { status: result.status, events: events.map(e => ({ level: e.level, data: e.data })), incidents: inventory.incidents.map((i: { kind: string; provider: string }) => `${i.kind}:${i.provider}`) };
      const expected = { status: 'done', events: [{ level: 'info', data: { providers: ['azure', 'runpod'] } }], incidents: ['census-blind:azure', 'census-blind:runpod'] };
      ctx.recorder.event('reconcile-census-scope', observed);
      return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
    } finally { unregister(); }
  },
}];
