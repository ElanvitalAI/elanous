/**
 * SIM-WORLD scenario: CLOUD-INVENTORY-RECONCILE (0.4.12 · OP)
 * GUARDIAN's full cloud census ↔ world registry in one tick: an untagged running VM outside the registry and a GCP census that is
 * unavailable must surface as incidents (cloud-only ⊕ census-blind) with a register-or-terminate deadline row, not as a silent
 * `drift []`. Real path: reconcileCloudInventory → reconcileClouds over a temp lease ledger written by writeHost. Doubles: the cloud
 * census (network boundary) and the clock.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { reconcileClouds, writeHost, type CloudCensus } from '../../../resource-ledger/host-registry.js';
import { reconcileCloudInventory } from '../../../guardian/cloud-inventory-reconcile.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runCloudInventoryReconcile(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const ledger = join(ctx.universeRoot, 'cloud-inventory-events.jsonl');
  const policy = join(ctx.universeRoot, 'cloud-inventory-policy.json');
  const schema = loadHostTagSchema();
  const t0 = new Date('2026-12-11T01:00:00Z');
  const t1 = new Date('2026-12-11T01:31:00Z');
  const stray = `svc-untagged-s${ctx.seed}`;
  writeFileSync(ledger, '');
  writeFileSync(policy, JSON.stringify({ hosts: {} }));
  writeHost({ op: 'add', host: 'aws1', addTags: ['cloud:aws'], by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath: ledger, now: t0, schema });
  writeHost({ op: 'add', host: 'gcp1', addTags: ['cloud:gcp'], by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath: ledger, now: t0, schema });
  const mine = new Set(['aws1', 'gcp1', stray]);
  const facts = () => {
    resetResourceFactsCache();
    const f = resourceFacts({ ledgerPath: ledger, policyFile: policy, now: t0 });
    return { active: f.hosts.filter(h => mine.has(h.host)), retired: (f.retiredHosts ?? []).filter(h => mine.has(h.host)) };
  };
  const aws1 = { provider: 'aws', id: 'i-aws1', name: 'aws1', state: 'running' };
  const blindCensus: CloudCensus = { instances: [aws1, { provider: 'aws', id: `i-${stray}`, name: stray, state: 'running' }], measured: ['aws', 'azure', 'runpod'], unavailable: ['gcp'] };
  const cleanCensus: CloudCensus = { instances: [aws1, { provider: 'gcp', id: 'g-gcp1', name: 'gcp1', state: 'running' }], measured: ['aws', 'gcp', 'azure', 'runpod'], unavailable: [] };
  const base = { schema, facts, recentlyProposed: () => false, log: () => undefined };

  const first = await reconcileCloudInventory({ ...base, now: t0, census: async () => blindCensus, previous: null });
  const second = await reconcileCloudInventory({ ...base, now: t1, census: async () => blindCensus,
    previous: { deadlines: first.deadlines, costReportAt: first.costReportAt } });
  const clean = await reconcileCloudInventory({ ...base, now: t1, census: async () => cleanCensus,
    previous: { deadlines: [], costReportAt: t0.toISOString() } });
  const legacyClean = await reconcileClouds({ schema, facts, recentlyProposed: () => false, now: t1, census: async () => cleanCensus });
  // A new machine is entered while the clouds are asked: their answer does not know it. The next round does, and one that is really gone is found then.
  const born = `spot-aws-new-s${ctx.seed}`; mine.add(born);
  const during = await reconcileClouds({ schema, facts, recentlyProposed: () => false, now: t1, census: async () => {
    writeHost({ op: 'add', host: born, addTags: ['cloud:aws'], by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath: ledger, now: t0, schema });
    return cleanCensus;
  } });
  const later = await reconcileClouds({ schema, facts, recentlyProposed: () => false, now: t1, census: async () => cleanCensus });
  resetResourceFactsCache();

  const observed = {
    first: {
      status: first.status,
      drift: first.report.drift.map(d => `${d.kind}:${d.host}`),
      incidents: first.incidents.map(i => ({ kind: i.kind, provider: i.provider, hosts: i.hosts })),
      deadlines: first.deadlines,
      cost: first.costReport ? { rows: first.costReport.rows, totalUsdPerDay: first.costReport.totalUsdPerDay, complete: first.costReport.complete } : null,
    },
    second: { deadlines: second.deadlines.map(d => ({ host: d.host, detectedAt: d.detectedAt, overdue: d.overdue })), cost: second.costReport !== null },
    clean: { status: clean.status, incidents: clean.incidents.length, deadlines: clean.deadlines.length, cost: clean.costReport !== null,
      sameAsMain: JSON.stringify(clean.report) === JSON.stringify(legacyClean) },
    born: [during, later].map(r => r.drift.map(d => `${d.kind}:${d.host}`)),
  };
  ctx.recorder.event('cloud-inventory-reconcile', observed);
  const expected = {
    first: {
      status: 'incident',
      drift: [`cloud-unregistered:${stray}`],
      incidents: [
        { kind: 'census-blind', provider: 'gcp', hosts: ['gcp1'] },
        { kind: 'cloud-only', provider: 'aws', hosts: [stray] },
      ],
      deadlines: [{ host: stray, provider: 'aws', detectedAt: '2026-12-11T01:00:00.000Z', dueAt: '2026-12-11T01:30:00.000Z', overdue: false, action: 'register-or-terminate' }],
      cost: {
        rows: [
          { provider: 'aws', measured: true, vms: 2, running: 2, usdPerDay: 8 },
          { provider: 'gcp', measured: false, vms: null, running: null, usdPerDay: null },
          { provider: 'azure', measured: true, vms: 0, running: 0, usdPerDay: 0 },
          { provider: 'runpod', measured: true, vms: 0, running: 0, usdPerDay: 0 },
        ],
        totalUsdPerDay: 8,
        complete: false,
      },
    },
    second: { deadlines: [{ host: stray, detectedAt: '2026-12-11T01:00:00.000Z', overdue: true }], cost: false },
    clean: { status: 'clean', incidents: 0, deadlines: 0, cost: false, sameAsMain: true },
    born: [[], [`registry-missing:${born}`]],
  };
  const ok = JSON.stringify(observed) === JSON.stringify(expected);
  return ok ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOUD-INVENTORY-RECONCILE',
  title: 'Untagged running VM ⊕ unavailable GCP census → census-blind ⊕ cloud-only incidents ⊕ 30-minute deadline in one tick',
  run: runCloudInventoryReconcile,
}];
