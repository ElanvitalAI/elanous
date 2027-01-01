// INCIDENT-CASE-RESOLVE-VERB (0.4.12 P0 · 12-11) — the auto-resolve sweep and the stale empty lock, literal expectations.
// Scenes: a vanished spot VM incident → resolved · a KPI-recovered incident → resolved · host still live / KPI still in breach /
// an unreadable fact → stay open · a backlog sweeps BEFORE tick climbs · an empty lock older than stale_empty_ms is taken over
// (12-09 21:35 → 12-11: an empty incident.lock refused every raise as «ledger busy») while a fresh empty lock is still busy.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveAutoResolveFacts } from './live.js';
import { runCaseAutoResolve } from '../../cli/case-resolve-cli.js';
import { autoResolvePlan, autoResolveSweep, loadIncidentPolicy, parseIncidentPolicy, POLICY_PATH, raise, readIncidents, tick, type AutoResolveFacts, type IncidentIo, type IncidentNotice } from './index.js';

const open = (key: string) => ({ key, seenAt: 0, by: ['DET'] });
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
    expect([policy!.autoResolve!.maxPerSweep, policy!.autoResolve!.rules.map(r => `${r.id}:${r.fact}`), policy!.lockStaleEmptyMs]).toEqual([50, ['host-gone:host-gone', 'kpi-recovered:kpi-ok', 'readback-met:readback-met', 'pr-closed:pr-closed', 'pr-merge-conflict-closed:pr-closed', 'pr-review-must-fix-closed:pr-closed', 'pr-pregate-red-closed:pr-closed', 'pr-baseline-failing-focused-closed:pr-closed', 'loop-ticks-again:loop-ticked', 'not-seen-again:quiet'], 10000]);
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

  test('resident recovery requires every fresh, measured row', () => {
    const w = world();
    const home = join(w.stateRoot, 'loop-agents', 'sample'); mkdirSync(home, { recursive: true });
    const path = join(home, 'elan-incident-readings.json');
    const write = (rows: unknown, stamp = at(2).toISOString()) => writeFileSync(path, JSON.stringify({ at: stamp, maxAgeMin: 10, rows }));
    const row = (value: number | null, stamp = at(2).toISOString()) => ({ dir: 'at_least', target: 2, reading: value === null ? null : { kind: 'value', value }, observedAt: stamp });
    const live = liveAutoResolveFacts(w.stateRoot, { now: () => at(3) });
    write([row(2), row(3)]); expect(live.kpiOk('sample', at(0).getTime())).toBe(true);
    write([row(2), row(1)]); expect(live.kpiOk('sample', at(0).getTime())).toBe(false);
    write([row(2), row(null)]); expect(live.kpiOk('sample', at(0).getTime())).toBeNull();
    write([]); expect(live.kpiOk('sample', at(0).getTime())).toBeNull();
    write([row(2, at(0).toISOString())]); expect(live.kpiOk('sample', at(0).getTime())).toBeNull();
    write([row(2)], at(-20).toISOString()); expect(live.kpiOk('sample', at(0).getTime())).toBeNull();
    writeFileSync(path, '{broken'); expect(live.kpiOk('sample', at(0).getTime())).toBeNull();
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
    const plan = autoResolvePlan(['readback:bounce:HAND-05:msg:1', 'unmeasured:bounce:UX:msg:2', 'readback:bounce:CLAUDE-OP:msg:3'].map(open), policy!.autoResolve!,
      facts({ readbackMet: id => (id === 'bounce:HAND-05:msg:1' ? true : id === 'bounce:UX:msg:2' ? false : null) }));
    expect(plan.map(s => s.key)).toEqual(['readback:bounce:HAND-05:msg:1']);
  });

  test('max_per_sweep caps one sweep', () => {
    const { policy } = loadIncidentPolicy();
    const keys = Array.from({ length: 80 }, (_, i) => open(`elan-contradiction:run-doctor:${i}`));
    expect(autoResolvePlan(keys, policy!.autoResolve!, facts()).length).toBe(50);
  });

  test('a fault reported again between the reading and the write stays open', () => {
    const w = world(); seed(w);
    const key = 'elan-contradiction:run-doctor:acted-0';
    const io = { ...w, facts: facts({ kpiOk: a => { if (a !== 'run-doctor') return null; raise(w, { key, owner: 'OP', detail: 'again', by: 'DET-3' }, at(4)); return true; } }) };
    expect(autoResolveSweep(io, at(5)).resolved.map(s => s.key)).toEqual(['vm-roster-warn:elanous-spot-aws-12062309-odpo:not-in-map']);
    expect(state(w)[key]).toBe('detected');
  });

  test('live readers: silence counts only from a detector that kept ticking · a KPI measured before the fault says nothing', () => {
    const w = world(undefined); const now = T0 + 25 * 3_600_000;
    const live = liveAutoResolveFacts(w.stateRoot, { now: () => new Date(now) });
    const ticks = (agent: string, minutesAgo: number[], v: number | null = 1) => {
      const dir = join(w.stateRoot, 'loop-agents', agent); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'state.json'), JSON.stringify({ kpiOk: true, kpiHistory: minutesAgo.map(m => ({ at: new Date(now - m * 60_000).toISOString(), v })) }));
    };
    const quiet = (by: string[], seenAt = T0) => live.quietFor!({ key: 'k', seenAt, by }, 24, 12, 6);
    const running = Array.from({ length: 12 }, (_, i) => 22 * 60 - i * 120);
    expect(quiet(['DSP'])).toBeNull(); // no tick ledger
    ticks('dsp', running);
    expect([quiet(['DSP']), quiet(['loop:dsp']), quiet(['DSP', 'COS']), quiet([]), quiet(['DSP'], now - 3_600_000)]).toEqual([true, true, null, null, false]);
    ticks('dsp', running.map(m => m + 120)); // its newest tick is two hours old: it stopped
    expect(quiet(['DSP'])).toBeNull();
    ticks('dsp', running.slice(1)); expect(quiet(['DSP'])).toBeNull(); // too few ticks
    ticks('dsp', [23 * 60, ...Array.from({ length: 12 }, (_, i) => 110 - i * 10)]); expect(quiet(['DSP'])).toBeNull(); // away for 21 hours, then twelve quick ticks
    ticks('dsp', Array.from({ length: 12 }, (_, i) => 110 - i * 10)); expect(quiet(['DSP'])).toBeNull(); // the same, with nothing left from before
    ticks('dsp', running, null); expect(quiet(['DSP'])).toBeNull(); // ticks that measured nothing
    // kpiOk stays true in the file of a loop that stopped
    ticks('dsp', [60]);
    expect([live.kpiOk('dsp', now - 2 * 3_600_000), live.kpiOk('dsp', now - 1_800_000)]).toEqual([true, null]);
  });

  test('the CLI door: eln case auto-resolve prints the counts per rule', () => {
    const w = world(); seed(w);
    const dry = runCaseAutoResolve({ stateRoot: w.stateRoot, now: () => at(5), dryRun: true, facts: facts() });
    expect(dry.exitCode).toBe(0);
    expect(dry.output.split('\n')[0]).toBe('would resolve 2 · kept open 5 (host-gone 1 · kpi-recovered 1)');
    expect(runCaseAutoResolve({ stateRoot: w.stateRoot, now: () => at(5), facts: facts() }).output.split('\n')[0]).toBe('resolved 2 · kept open 5 (host-gone 1 · kpi-recovered 1)');
  });

  test('closed PR pregate-red resolves only on a positive closed fact', () => {
    const { policy } = loadIncidentPolicy();
    const prFacts = facts({ prClosed: pr => pr === 600 ? true : pr === 601 ? false : null });
    const plan = autoResolvePlan(['pr-600-pregate-red', 'pr-601-pregate-red', 'pr-602-pregate-red', 'pr-600-pregate-red-extra'].map(open), policy!.autoResolve!, prFacts);
    expect(plan).toEqual([{ key: 'pr-600-pregate-red', seenAt: 0, rule: 'pr-pregate-red-closed', why: 'auto-resolve pr-pregate-red-closed: PR #600 is closed' }]);
  });

  test('closed PR baseline-failing-focused resolves only on a positive closed fact', () => {
    const { policy } = loadIncidentPolicy();
    const prFacts = facts({ prClosed: pr => pr === 600 ? true : pr === 601 ? false : null });
    const plan = autoResolvePlan(['pr-600-baseline-failing-focused', 'pr-601-baseline-failing-focused', 'pr-602-baseline-failing-focused', 'pr-600-baseline-failing-focused-extra'].map(open), policy!.autoResolve!, prFacts);
    expect(plan).toEqual([{ key: 'pr-600-baseline-failing-focused', seenAt: 0, rule: 'pr-baseline-failing-focused-closed', why: 'auto-resolve pr-baseline-failing-focused-closed: PR #600 is closed' }]);
  });

  test('closed review blocker resolves but open or unmeasured PRs stay open', () => {
    const w = world(facts({ prClosed: pr => pr === 600 ? true : pr === 601 ? false : null }));
    for (const pr of [600, 601, 602]) expect(raise(w, { key: `pr-${pr}-review-must-fix`, owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'review', by: 'LAND-GRAPH' }, at(0)).outcome).toBe('opened');
    expect(tick(w, at(5)).autoResolved).toEqual(['pr-600-review-must-fix']);
    expect(state(w)).toEqual({ 'pr-600-review-must-fix': 'resolved', 'pr-601-review-must-fix': 'detected', 'pr-602-review-must-fix': 'detected' });
    tick(w, at(5));
    expect(state(w)['pr-600-review-must-fix']).toBe('resolved');
  });
  // FAIL-STRUCT-278E69F342E0BB6EB7E0-3757: `pr-<n>-merge-conflict` (land-graph · TRAIN-MANAGER lane) had no closing rule —
  // the PR merged/closed and the incident stayed open, so every COS owner-sla tick re-minted «does not close pr-merge-conflict
  // in time» (x3). The pr-closed reader ends it the moment the PR leaves a fresh open-PR list.
  test('pr-merge-conflict-closed: a merged/closed PR resolves the land-graph conflict incident · an open PR or unknown stays open', () => {
    const { policy } = loadIncidentPolicy();
    const prFacts = facts({ prClosed: (pr) => (pr === 600 ? true : pr === 601 ? false : null) });
    const plan = autoResolvePlan(['pr-600-merge-conflict', 'pr-601-merge-conflict', 'pr-602-merge-conflict', 'pr-603-stale-base-revert'].map(open), policy!.autoResolve!, prFacts);
    expect(plan).toEqual([{ key: 'pr-600-merge-conflict', seenAt: 0, rule: 'pr-merge-conflict-closed', why: 'auto-resolve pr-merge-conflict-closed: PR #600 is closed' }]);
    // the sweep resolves the incident and the next tick never re-mints the SLA card (cause gone → row resolved)
    const w = world(prFacts);
    expect(raise(w, { key: 'pr-600-merge-conflict', owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'land refusal: merge-conflict', by: 'LAND-GRAPH' }, at(0)).outcome).toBe('opened');
    const swept = autoResolveSweep(w, at(5));
    expect(swept.resolved.map(s => `${s.rule}:${s.key}`)).toEqual(['pr-merge-conflict-closed:pr-600-merge-conflict']);
    expect(state(w)['pr-600-merge-conflict']).toBe('resolved');
    // unrelated refusal classes keep their own keys (no accidental broad match)
    expect(autoResolvePlan([open('pr-603-stale-base-revert')], policy!.autoResolve!, prFacts)).toEqual([]);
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
