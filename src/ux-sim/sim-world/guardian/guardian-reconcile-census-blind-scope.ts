// Drive the graph nodes with only cloud discovery and registry facts faked.
import { reconcileStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import type { CloudCensus } from '../../../resource-ledger/host-registry.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-RECONCILE-CENSUS-BLIND-SCOPE-NODES',
  title: 'Inventory-only blind providers do not fail reconcile verification',
  async run(ctx) {
    const now = new Date('2026-12-24T00:00:00Z');
    const census: CloudCensus = { instances: [], measured: ['aws', 'gcp'], unavailable: ['azure', 'runpod'] };
    const deps = { now, facts: () => ({ active: [], retired: [] }), census: async () => census, power: false as const };
    const step = await reconcileStep(ctx.universeRoot, deps);
    const verify = verifyStep(ctx.universeRoot, now.getTime());
    const inventory = JSON.parse(readFileSync(join(ctx.universeRoot, 'host-registry/reconcile/inventory.json'), 'utf8'));
    const incidents = inventory.incidents.map((i: { kind: string; provider: string }) => `${i.kind}:${i.provider}`);
    const bad = await reconcileStep(ctx.universeRoot, { ...deps, census: async () => ({ ...census, measured: ['aws'], unavailable: ['gcp', 'azure', 'runpod'] }) });
    const badVerify = verifyStep(ctx.universeRoot, now.getTime());
    const observed = { step: step.outcome, verify: verify.outcome, incidents, bad: bad.outcome, badVerify: badVerify.outcome };
    const expected = { step: 'ok', verify: 'ok', incidents: ['census-blind:azure', 'census-blind:runpod'], bad: 'fail', badVerify: 'fail' };
    ctx.recorder.event('reconcile-scope', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
