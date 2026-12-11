// INCIDENT-CASE-RESOLVE-VERB (0.4.12 P0 · 12-11) — the auto-resolve sweep and the stale empty lock, literal expectations.
// Scenes: a vanished spot VM incident → resolved · a KPI-recovered incident → resolved · host still live / KPI still in breach /
// an unreadable fact → stay open · a backlog sweeps BEFORE tick climbs · an empty lock older than stale_empty_ms is taken over
// (12-09 21:35 → 12-11: an empty incident.lock refused every raise as «ledger busy») while a fresh empty lock is still busy.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCaseAutoResolve } from '../../cli/case-resolve-cli.js';
import { autoResolvePlan, autoResolveSweep, loadIncidentPolicy, parseIncidentPolicy, POLICY_PATH, raise, readIncidents, tick, type AutoResolveFacts, type IncidentIo, type IncidentNotice } from './index.js';

const T0 = Date.parse('2026-12-11T12:00:00Z');
const at = (m: number) => new Date(T0 + m * 60_000);
const facts = (over: Partial<AutoResolveFacts> = {}): AutoResolveFacts => ({
  hostGone: h => (h === 'spot-aws-12062309-odpo' ? true : h === 'msb1' ? false : null),
  kpiOk: a => (a === 'run-doctor' ? true : a === 'review-loop' ? false : null),
  readbackMet: () => null,
  ...over,
});
function world(f: AutoResolveFacts | undefined = facts()): IncidentIo & { sent: IncidentNotice[] } {
  const { policy } = loadIncidentPolicy();
  const sent: IncidentNotice[] = [];
  return { stateRoot: mkdtempSync(join(tmpdir(), 'incident-ar-')), policy: policy!, notify: n => { sent.push(n); }, sent, ...(f ? { facts: f } : {}) };
}
const KEYS = [
  'vm-roster-warn:elanous-spot-aws-12062309-odpo:not-in-map', // retired spot (cloud name carries the fleet prefix) → resolved
  'els-update-all-remote:msb1', // host still live → open
  'els-update-all-remote:gcp9', // unknown host row → open (never «gone» on absence)
  'elan-contradiction:run-doctor:acted-0', // KPI back in range → resolved
  'elan-contradiction:review-loop:acted-0', // KPI still in breach → open
  'elan-contradiction:ghost-agent:acted-0', // no state → open
  'supply-hole:SIM-INIT-FROM-AGENT', // no rule → open
];
function seed(w: IncidentIo) { for (const key of KEYS) expect(raise(w, { key, owner: 'OP', severity: 'P1', detail: key, by: `DET-${KEYS.indexOf(key)}` }, at(0)).outcome).toBe('opened'); }
const state = (w: IncidentIo) => Object.fromEntries(readIncidents(w).map(i => [i.key, i.state]));

describe('INCIDENT-CASE-RESOLVE-VERB auto-resolve', () => {
  test('the shipped policy declares the rules · a bad rule is an error, never a silent default', () => {
    const { policy } = loadIncidentPolicy();
    expect([policy!.autoResolve!.maxPerSweep, policy!.autoResolve!.rules.map(r => `${r.id}:${r.fact}`), policy!.lockStaleEmptyMs]).toEqual([50, ['host-gone:host-gone', 'kpi-recovered:kpi-ok', 'readback-met:readback-met'], 10000]);
    const text = readFileSync(POLICY_PATH, 'utf8');
    expect(parseIncidentPolicy(text.replace('fact: kpi-ok', 'fact: guess')).error).toContain('auto_resolve.rules');
    expect(parseIncidentPolicy(text.replace('max_per_sweep: 50', 'max_per_sweep: 0')).error).toContain('max_per_sweep');
    expect(parseIncidentPolicy(text.replace('stale_empty_ms: 10000', 'stale_empty_ms: -1')).error).toContain('stale_empty_ms');
  });

  test('vanished spot host → resolved · KPI recovered → resolved · live host / breach / unknown / no rule → stay open', () => {
    const w = world(); seed(w);
    const r = autoResolveSweep(w, at(5));
    expect(r.resolved.map(s => `${s.rule}:${s.key}`)).toEqual(['host-gone:vm-roster-warn:elanous-spot-aws-12062309-odpo:not-in-map', 'kpi-recovered:elan-contradiction:run-doctor:acted-0']);
    expect(r.kept).toBe(5);
    expect(state(w)).toEqual({
      'vm-roster-warn:elanous-spot-aws-12062309-odpo:not-in-map': 'resolved', 'els-update-all-remote:msb1': 'detected', 'els-update-all-remote:gcp9': 'detected',
      'elan-contradiction:run-doctor:acted-0': 'resolved', 'elan-contradiction:review-loop:acted-0': 'detected', 'elan-contradiction:ghost-agent:acted-0': 'detected',
      'supply-hole:SIM-INIT-FROM-AGENT': 'detected',
    });
    const closed = readIncidents(w).find(i => i.key === 'elan-contradiction:run-doctor:acted-0')!;
    expect(closed.history.at(-1)).toMatchObject({ by: 'incident:auto-resolve', why: 'auto-resolve kpi-recovered: run-doctor KPI back in range' });
  });

  test('a backlog sweeps BEFORE the tick climbs — the closed causes send no ladder mail', () => {
    const w = world(); seed(w); w.sent.length = 0;
    const t = tick(w, at(61)); // every P1 clock (60 min) expired
    expect(t.autoResolved).toEqual(['vm-roster-warn:elanous-spot-aws-12062309-odpo:not-in-map', 'elan-contradiction:run-doctor:acted-0']);
    const moved = [...t.climbed, ...t.carded, ...t.deferred];
    expect(moved.some(k => k.startsWith('vm-roster-warn:') || k.startsWith('elan-contradiction:run-doctor'))).toBe(false);
    expect(moved.length).toBe(5);
  });

  test('an unreadable fact never resolves (reader throws → unknown) · dry run writes nothing', () => {
    const w = world(facts({ hostGone: () => { throw new Error('registry down'); }, kpiOk: () => null })); seed(w);
    expect(autoResolveSweep(w, at(5)).resolved).toEqual([]);
    const w2 = world(); seed(w2);
    expect(autoResolveSweep(w2, at(5), { dryRun: true }).resolved.length).toBe(2);
    expect(Object.values(state(w2)).filter(s => s === 'resolved').length).toBe(0);
  });

  test('readback-met: a later confirmed readback of the same action · target closes readback:<id>', () => {
    const { policy } = loadIncidentPolicy();
    const plan = autoResolvePlan(['readback:bounce:HAND-05:msg:1', 'unmeasured:bounce:UX:msg:2', 'readback:bounce:CLAUDE-OP:msg:3'], policy!.autoResolve!,
      facts({ readbackMet: id => (id === 'bounce:HAND-05:msg:1' ? true : id === 'bounce:UX:msg:2' ? false : null) }));
    expect(plan.map(s => s.key)).toEqual(['readback:bounce:HAND-05:msg:1']);
  });

  test('max_per_sweep caps one sweep', () => {
    const { policy } = loadIncidentPolicy();
    const keys = Array.from({ length: 80 }, (_, i) => `elan-contradiction:run-doctor:${i}`);
    expect(autoResolvePlan(keys, policy!.autoResolve!, facts()).length).toBe(50);
  });

  test('the CLI door: eln case auto-resolve prints the counts per rule', () => {
    const w = world(); seed(w);
    const dry = runCaseAutoResolve({ stateRoot: w.stateRoot, now: () => at(5), dryRun: true, facts: facts() });
    expect(dry.exitCode).toBe(0);
    expect(dry.output.split('\n')[0]).toBe('would resolve 2 · kept open 5 (host-gone 1 · kpi-recovered 1)');
    expect(runCaseAutoResolve({ stateRoot: w.stateRoot, now: () => at(5), facts: facts() }).output.split('\n')[0]).toBe('resolved 2 · kept open 5 (host-gone 1 · kpi-recovered 1)');
  });
});

describe('INCIDENT-CASE-RESOLVE-VERB stale empty lock', () => {
  const lockOf = (w: IncidentIo) => { const dir = join(w.stateRoot, 'incidents'); mkdirSync(dir, { recursive: true }); return join(dir, 'incident.lock'); };
  test('an empty lock older than stale_empty_ms is taken over → raise opens', () => {
    const w = world(undefined); const lock = lockOf(w);
    writeFileSync(lock, ''); const old = (Date.now() - 60_000) / 1000; utimesSync(lock, old, old);
    expect(raise(w, { key: 'k-stale', owner: 'OP', detail: 'd', by: 'DET' }, at(0)).outcome).toBe('opened');
  });
  test('a fresh empty lock (a holder between open and write) is still busy', () => {
    const { policy } = loadIncidentPolicy();
    const w: IncidentIo = { ...world(undefined), policy: { ...policy!, lockWaitMs: 50 } }; const lock = lockOf(w);
    writeFileSync(lock, '');
    expect(raise(w, { key: 'k-fresh', owner: 'OP', detail: 'd', by: 'DET' }, at(0))).toMatchObject({ outcome: 'refused', error: 'ledger busy' });
  });
});
