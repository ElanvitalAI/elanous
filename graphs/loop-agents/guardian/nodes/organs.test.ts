// GUARDIAN pack organs (대표 12-05 16:21 «슈퍼 엘란의 장치들») — test universe: temp state roots, synthetic reconcile reports.
// Proves: the reconcile graph's organ files make the pulse contract see an act (registry-reconcile) and a reasoned decline
// (vm-retire) — never silence · a missing / stale organ file is a decline · the autopsy node keeps a lesson and promotes a repeat.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateContract, readGraphOrgans, valueReading, type ContractKpi } from '../../../../src/kit/elan-resident/contract.js';
import { parseElanResident } from '../../../../src/kit/elan-resident/index.js';
import type { ReconcileReport } from '../../../../src/resource-ledger/host-registry.js';
import { autopsyStep, graphOrganFiles } from './organs.js';
import { writeOrgans } from './host-reconcile.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'guardian-organs-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const home = () => join(root, 'loop-agents', 'guardian');
const spec = { 'registry-reconcile': { graph: 'host-registry-reconcile', file: 'organs/registry-reconcile.json' }, 'vm-retire': { graph: 'host-registry-reconcile', file: 'organs/vm-retire.json' } };
const report = (at: string): ReconcileReport => ({
  at, measured: ['aws', 'gcp'], unavailable: [],
  drift: [
    { kind: 'cloud-unregistered', host: 'nb', provider: 'aws', detail: 'elanous-nb running', heal: { op: 'add', host: 'nb', reason: 'r' }, safe: true },
    { kind: 'retired-still-running', host: 'old1', provider: 'gcp', detail: 'old1 (g-1) is RUNNING in gcp but the registry says retired — it still bills', heal: { op: 'restore', host: 'old1', reason: 'r' }, safe: false, costUsdPerDay: 4 },
  ],
  applied: [{ host: 'nb', kind: 'cloud-unregistered', result: 'applied', why: 'ok' }],
  proposed: [{ host: 'old1', kind: 'retired-still-running' }],
  escalations: ['[수호자 · CROWN 검토 요청] old1 (g-1) is RUNNING in gcp but the registry says retired — it still bills — stop/delete is a CROWN decision'],
  escalationFailures: [],
});

describe('graph organs — the declaration and the reader', () => {
  test('the real agent.yaml declares both reconcile organs, and the elan parser accepts graph_organs', () => {
    expect(graphOrganFiles('host-registry-reconcile')).toEqual({ 'registry-reconcile': 'organs/registry-reconcile.json', 'vm-retire': 'organs/vm-retire.json' });
    const raw = { self_check: { after_min: 20 }, brain: { model: 'apex', per_hour_max: 2, timeout_sec: 60, picks_max: 2 }, contract: { organs: { k: ['o'] }, graph_organs: { o: { graph: 'g', file: 'organs/o.json' } }, silence_bus_every_min: 60, activation: { grace_min: 20, repair_to: 'RUN-DOCTOR' } } };
    const p = parseElanResident(raw, v => (typeof v === 'number' ? v : null));
    expect(p.errors).toEqual([]);
    expect(p.spec?.contract?.graphOrgans).toEqual({ o: { graph: 'g', file: 'organs/o.json' } });
    expect(parseElanResident({ ...raw, contract: { ...raw.contract, graph_organs: { o: { graph: 'g', file: '../x' } } } }, v => (typeof v === 'number' ? v : null)).errors.length).toBe(1);
  });
  test('missing or stale organ file = a decline with the reason (never silence)', () => {
    const now = Date.parse('2026-12-05T08:00:00Z');
    expect(readGraphOrgans(spec, home(), now, 60).declined['registry-reconcile']).toContain('has not written');
    writeOrgans(root, report('2026-12-05T05:00:00Z'));
    expect(readGraphOrgans(spec, home(), now, 60).declined['vm-retire']).toContain('last ran 180m ago');
  });
});

describe('synthetic reconcile run → KPI file ⊕ organ files → the contract', () => {
  test('drift healed = registry-reconcile acts · a still-billing retired VM = vm-retire acts (CROWN request) and declines the delete', () => {
    const at = '2026-12-05T08:00:00Z';
    writeOrgans(root, report(at));
    const kpi = JSON.parse(readFileSync(join(home(), 'host-registry.json'), 'utf8'));
    expect(kpi.kpi).toEqual({ drift: 1, remnantCostUsdPerDay: 4 });   // nb healed · old1 still open and billing
    const g = readGraphOrgans(spec, home(), Date.parse(at) + 60_000, 60);
    expect(Object.keys(g.acted).sort()).toEqual(['registry-reconcile:nb', 'vm-retire:old1']);
    expect(g.declined['vm-retire']).toContain('CROWN decision');
    expect(g.declined['registry-reconcile']).toBeUndefined();
    const kpis: ContractKpi[] = [
      { name: 'host_registry_drift', dir: 'at_most', target: 0, reading: valueReading(1) },
      { name: 'remnant_cost_usd_per_day', dir: 'at_most', target: 0, reading: valueReading(4) },
    ];
    const v = evaluateContract({ organs: { host_registry_drift: ['registry-reconcile'], remnant_cost_usd_per_day: ['vm-retire'] } }, {
      kpis, acts: Object.keys(g.acted).map(k => ({ action: k.slice(0, k.indexOf(':')), target: k.slice(k.indexOf(':') + 1), via: 'acted' as const })),
      available: new Set(['registry-reconcile', 'vm-retire']), declined: g.declined, brainMissing: [], excluded: {},
    });
    expect(v.counts.silence).toBe(0);
    expect(v.records.filter(r => r.kind === 'action').map(r => (r as { organ: string }).organ).sort()).toEqual(['registry-reconcile', 'vm-retire']);
  });
  test('an incomplete census makes the KPIs unobservable and the reconcile organ declines with the reason', () => {
    writeOrgans(root, { ...report('2026-12-05T08:00:00Z'), measured: ['aws'], unavailable: ['gcp'] });
    expect(JSON.parse(readFileSync(join(home(), 'host-registry.json'), 'utf8')).kpi).toEqual({ drift: null, remnantCostUsdPerDay: null });
    expect(readGraphOrgans(spec, home(), Date.parse('2026-12-05T08:01:00Z'), 60).declined['registry-reconcile']).toContain('census incomplete');
  });
});

describe('graph organ acts are reported once per run', () => {
  test('the pulse that already read a run does not report it again; the next run is a new act', () => {
    const at = '2026-12-05T08:00:00Z';
    writeOrgans(root, report(at));
    const first = readGraphOrgans(spec, home(), Date.parse(at) + 60_000, 60);
    expect(Object.keys(first.acted)).toHaveLength(2);
    const second = readGraphOrgans(spec, home(), Date.parse(at) + 120_000, 60, first.seen);
    expect(second.acted).toEqual({});
    expect(second.declined['vm-retire']).toContain('CROWN decision');   // the decline still stands while the VM bills
    writeOrgans(root, report('2026-12-05T08:30:00Z'));
    expect(Object.keys(readGraphOrgans(spec, home(), Date.parse('2026-12-05T08:31:00Z'), 60, second.seen).acted)).toHaveLength(2);
  });
});

describe('autopsy node', () => {
  test('each failure → a classified row ⊕ lesson · the same class 3× in 7 days → a policy candidate and a Bloom 4·5 retro', () => {
    const yaml = join(root, 'agent.yaml'); writeFileSync(yaml, 'memory:\n  lesson_to_policy_after: 3\n');
    const t0 = Date.parse('2026-12-05T08:00:00Z');
    const outs = [0, 1, 2].map(i => autopsyStep(root, 'codex-mirror', { cls: 'push-failed:gcp3', detail: 'gcp3 rc=255 ssh timeout' }, new Date(t0 + i * 3600_000), yaml));
    expect(outs.map(o => o.outcome)).toEqual(['ok', 'ok', 'ok']);
    expect(outs.map(o => o.repeats7d)).toEqual([1, 2, 3]);
    expect(outs[0]!.candidate).toBeNull();
    expect(String(outs[2]!.candidate)).toMatch(/^POLICY-CAND-GUARDIAN-/);
    expect(String(outs[2]!.retro)).toContain('7일 3회');
    const rows = readFileSync(join(home(), 'autopsy.jsonl'), 'utf8').trim().split('\n');
    expect(rows).toHaveLength(3);
    const semantic = JSON.parse(readFileSync(join(home(), 'memory-v34', 'semantic.json'), 'utf8'));
    expect(semantic.knowhow.some((k: string) => k.includes('push-failed:gcp3'))).toBe(true);
    expect(existsSync(join(home(), 'memory-v34', 'policy-candidates'))).toBe(true);
  });
  test('a lesson that cannot reach memory fails the node (the row is still kept)', () => {
    writeFileSync(join(root, 'bad.yaml'), 'memory: {}\n');
    mkdirSync(join(home(), 'memory-v34'), { recursive: true });
    writeFileSync(join(home(), 'memory-v34', 'working.json'), JSON.stringify({ schema: 'not-a-memory' }));
    const out = autopsyStep(root, 'host-registry-reconcile', { cls: 'census-unavailable:gcp', detail: 'gcloud auth expired' }, new Date('2026-12-05T08:00:00Z'), join(root, 'bad.yaml'));
    expect(out.outcome).toBe('fail');
    expect(readFileSync(join(home(), 'autopsy.jsonl'), 'utf8')).toContain('census-unavailable:gcp');
  });
});
