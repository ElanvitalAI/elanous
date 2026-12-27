// CLOUD-INVENTORY-RECONCILE — one tick: untagged running VM ⊕ gcp unavailable → census-blind ⊕ cloud-only incidents ⊕ deadline row.
// Real path: reconcileCloudInventory → reconcileClouds over a temp lease ledger written by writeHost. Doubles: census · clock.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostRegistryPolicyPath, loadHostTagSchema, parseHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { resetResourceFactsCache, resourceFacts } from '../kit/resource-facts/facts.js';
import { reconcileClouds, writeHost, type CloudCensus } from '../resource-ledger/host-registry.js';
import { reconcileCloudInventory } from './cloud-inventory-reconcile.js';
import { reconcileStep, verifyStep } from '../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import { debug } from '../debug/log.js';
import type { LogRecord } from '../mss/logging/record.js';

const schema = loadHostTagSchema();
const t0 = new Date('2026-12-11T01:00:00Z');
const t1 = new Date('2026-12-11T01:31:00Z');
const temps: string[] = [];
afterEach(() => {
  resetResourceFactsCache();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function world() {
  const root = mkdtempSync(join(tmpdir(), 'cloud-inventory-'));
  temps.push(root);
  const ledger = join(root, 'events.jsonl');
  const policy = join(root, 'policy.json');
  writeFileSync(ledger, '');
  writeFileSync(policy, JSON.stringify({ hosts: {} }));
  writeHost({ op: 'add', host: 'aws1', addTags: ['cloud:aws'], by: 'GUARDIAN', reason: 'test' }, { ledgerPath: ledger, now: t0, schema });
  writeHost({ op: 'add', host: 'gcp1', addTags: ['cloud:gcp'], by: 'GUARDIAN', reason: 'test' }, { ledgerPath: ledger, now: t0, schema });
  const mine = new Set(['aws1', 'gcp1', 'stray1']);
  return () => {
    resetResourceFactsCache();
    const f = resourceFacts({ ledgerPath: ledger, policyFile: policy, now: t0 });
    return { active: f.hosts.filter(h => mine.has(h.host)), retired: (f.retiredHosts ?? []).filter(h => mine.has(h.host)) };
  };
}

const aws1 = { provider: 'aws', id: 'i-aws1', name: 'aws1', state: 'running' };
const blind: CloudCensus = { instances: [aws1, { provider: 'aws', id: 'i-stray1', name: 'stray1', state: 'running' }], measured: ['aws', 'azure', 'runpod'], unavailable: ['gcp'] };
const clean: CloudCensus = { instances: [aws1, { provider: 'gcp', id: 'g-gcp1', name: 'gcp1', state: 'running' }], measured: ['aws', 'gcp', 'azure', 'runpod'], unavailable: [] };

describe('reconcileCloudInventory', () => {
  test('verify scopes unavailable inventory-only providers without hiding incidents', async () => {
    const root = mkdtempSync(join(tmpdir(), 'reconcile-verify-')); temps.push(root);
    const census: CloudCensus = { instances: [aws1, { provider: 'gcp', id: 'g-gcp1', name: 'gcp1', state: 'running' }], measured: ['aws', 'gcp'], unavailable: ['azure', 'runpod'] };
    const events: LogRecord[] = [];
    const unregister = debug.registerSink({ name: 'test-inventory-blind', emit: e => {
      if (e.category === 'loop.guardian' && e.event === 'inventory-census-unavailable') events.push(e);
    } });
    let step: Record<string, unknown>;
    try { step = await reconcileStep(root, { schema, facts: world(), now: t0, census: async () => census, recentlyProposed: () => false, power: false }); }
    finally { unregister(); }
    expect(events.map(e => ({ level: e.level, data: e.data }))).toEqual([{ level: 'info', data: { providers: ['azure', 'runpod'] } }]);
    expect(step.outcome).toBe('ok');
    expect(verifyStep(root, t0.getTime()).outcome).toBe('ok');
    const inventory = JSON.parse(readFileSync(join(root, 'host-registry/reconcile/inventory.json'), 'utf8'));
    expect(inventory.incidents.map((i: { kind: string; provider: string }) => `${i.kind}:${i.provider}`)).toEqual(['census-blind:azure', 'census-blind:runpod']);
    const coreBlind = { ...census, measured: ['aws'], unavailable: ['gcp', 'azure', 'runpod'] };
    await reconcileStep(root, { schema, facts: world(), now: t1, census: async () => coreBlind, recentlyProposed: () => false, power: false });
    expect(verifyStep(root, t1.getTime()).outcome).toBe('fail');
  });
  test('the shipped policy carries the inventory block (providers · deadline · cadence)', () => {
    const inv = parseHostTagSchema(readFileSync(hostRegistryPolicyPath(), 'utf8')).reconcile.inventory;
    expect(inv).toMatchObject({ providers: ['aws', 'gcp', 'azure', 'runpod'], cloudOnlyDeadlineMin: 30, costReportEveryH: 24 });
  });

  test('graphs/policies/host-registry.yaml drives census incidents and the register-or-terminate deadline', async () => {
    const policyPath = join(import.meta.dir, '../..', 'graphs/policies/host-registry.yaml');
    const shipped = parseHostTagSchema(readFileSync(policyPath, 'utf8'));
    const r = await reconcileCloudInventory({ schema: shipped, facts: world(), now: t0,
      census: async () => blind, recentlyProposed: () => false, log: () => undefined });
    expect(r.incidents.map(i => `${i.kind}:${i.provider}`)).toEqual(['census-blind:gcp', 'cloud-only:aws']);
    expect(r.deadlines).toEqual([{ host: 'stray1', provider: 'aws', detectedAt: '2026-12-11T01:00:00.000Z',
      dueAt: '2026-12-11T01:30:00.000Z', overdue: false, action: 'register-or-terminate' }]);
  });

  test('one tick: census-blind ⊕ cloud-only incidents ⊕ a 30-minute register-or-terminate deadline ⊕ the cost table', async () => {
    const facts = world();
    const logs: Array<Record<string, unknown>> = [];
    const r = await reconcileCloudInventory({ schema, facts, now: t0, census: async () => blind, recentlyProposed: () => false,
      previous: null, log: (_e, d) => { logs.push(d); } });
    expect(r.status).toBe('incident');
    expect(r.incidents.map(i => `${i.kind}:${i.provider}:${i.hosts.join('+')}`)).toEqual(['census-blind:gcp:gcp1', 'cloud-only:aws:stray1']);
    expect(r.deadlines).toEqual([{ host: 'stray1', provider: 'aws', detectedAt: '2026-12-11T01:00:00.000Z', dueAt: '2026-12-11T01:30:00.000Z',
      overdue: false, action: 'register-or-terminate' }]);
    expect(r.costReport?.complete).toBe(false);
    expect(r.costReportAt).toBe('2026-12-11T01:00:00.000Z');
    expect(logs[0]?.incidents).toEqual(['census-blind:gcp:gcp1', 'cloud-only:aws:stray1']);

    const next = await reconcileCloudInventory({ schema, facts, now: t1, census: async () => blind, recentlyProposed: () => false,
      previous: { deadlines: r.deadlines, costReportAt: r.costReportAt }, log: () => undefined });
    expect(next.deadlines.map(d => `${d.host}:${d.detectedAt}:${d.overdue}`)).toEqual(['stray1:2026-12-11T01:00:00.000Z:true']);
    expect(next.costReport).toBeNull();
  });

  test('a census outage cannot erase a cloud-only deadline or restart its clock on recovery', async () => {
    const facts = world();
    const base = { schema, facts, recentlyProposed: () => false, log: () => undefined };
    const first = await reconcileCloudInventory({ ...base, now: t0, census: async () => blind });
    const awsBlind: CloudCensus = { instances: [], measured: ['azure', 'runpod'], unavailable: ['aws', 'gcp'] };
    const outage = await reconcileCloudInventory({ ...base, now: t1, census: async () => awsBlind,
      previous: { deadlines: first.deadlines, costReportAt: first.costReportAt } });
    expect(outage.deadlines).toEqual([{ ...first.deadlines[0]!, overdue: true }]);
    const recovered = await reconcileCloudInventory({ ...base, now: new Date('2026-12-11T01:32:00Z'), census: async () => blind,
      previous: { deadlines: outage.deadlines, costReportAt: outage.costReportAt } });
    expect(recovered.deadlines).toEqual([{ ...first.deadlines[0]!, overdue: true }]);
    const resolved = await reconcileCloudInventory({ ...base, now: t1, census: async () => clean,
      previous: { deadlines: outage.deadlines, costReportAt: outage.costReportAt } });
    expect(resolved.deadlines).toEqual([]);
  });

  test('an open deadline keeps its original due time if policy changes', async () => {
    const facts = world();
    const base = { facts, recentlyProposed: () => false, log: () => undefined };
    const first = await reconcileCloudInventory({ ...base, schema, now: t0, census: async () => blind });
    const changed = { ...schema, reconcile: { ...schema.reconcile, inventory: { ...schema.reconcile.inventory!, cloudOnlyDeadlineMin: 120 } } };
    const next = await reconcileCloudInventory({ ...base, schema: changed, now: t1, census: async () => blind,
      previous: { deadlines: first.deadlines, costReportAt: first.costReportAt } });
    expect(next.deadlines).toEqual([{ ...first.deadlines[0]!, overdue: true }]);
  });

  test('the legacy reconcile alone reports no census-blind incident for the unavailable provider', async () => {
    const rep = await reconcileClouds({ schema, facts: world(), now: t0, census: async () => blind, recentlyProposed: () => false });
    expect(rep.drift.some(d => d.host === 'gcp1')).toBe(false);
    expect(rep.unavailable).toEqual(['gcp']);
  });

  test('a clean census is clean and keeps the main reconcile report unchanged', async () => {
    const facts = world();
    const r = await reconcileCloudInventory({ schema, facts, now: t1, census: async () => clean, recentlyProposed: () => false,
      previous: { deadlines: [], costReportAt: t0.toISOString() }, log: () => undefined });
    const legacy = await reconcileClouds({ schema, facts, now: t1, census: async () => clean, recentlyProposed: () => false });
    expect(r.status).toBe('clean');
    expect(r.incidents).toEqual([]);
    expect(r.deadlines).toEqual([]);
    expect(r.costReport).toBeNull();
    expect(JSON.stringify(r.report)).toBe(JSON.stringify(legacy));
  });
});
