// TRIGGER-STEWARD-MULTILANE scenes — drift · retry-wait spike · owner gap → prescription rows (1차 contract) ⊕ the live cycle on a
// temp state root (drift log read through the real loop-log path · own home writes · no repeat row) ⊕ the shared kind body.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyDrift, classifyWait, lastDriftBatch, parseStewardPolicy, stewardCycle, stewardLine, writtenFromLedger, type CapacityFacts, type DriftRow, type StewardTriggerRow } from './index.js';
import { capacityOwner, declOwner, ledgerSince, loadStewardPolicy, readCapacityFacts, readDriftBatch, readRegistryRows, runStewardCycle, stewardHome } from './live.js';
import { admitLaunch, deriveReserveMembers, classifyReserve, ensureLaunchTable, loadRunTimeoutPolicy, startRateGate } from '../../loops/trigger-launch.js';
import { parseLiaisonMap } from '../liaison/index.js';
import { launchesSince } from '../../loops/trigger-ledger-read.js';
import { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createTriggerStewardBody } from '../../loop-agent/v3/trigger-steward-kind.js';
import { openTriggerRegistry } from '../../loops/trigger-registry.js';

const policy = loadStewardPolicy();
const NOW = Date.parse('2026-12-17T01:00:00Z');
const HOUR = 3_600_000;
const row = (graphId: string, owner: string, o: Partial<StewardTriggerRow> = {}): StewardTriggerRow =>
  ({ graphId, owner, stage: 'live', lastStatus: 'done', lastAt: new Date(NOW - 10 * 60_000).toISOString(), registeredAt: '2026-12-01T00:00:00Z', cadenceMs: HOUR, ...o });
const actors = new Set(['OP', 'GUARDIAN', 'TC', 'COS']);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tmp = (): string => { const r = mkdtempSync(join(tmpdir(), 'trigger-steward-')); roots.push(r); return r; };

describe('TRIGGER-STEWARD-MULTILANE — lanes → KPI → prescription rows', () => {
  test('healthy lanes: KPI 0 · no rows', () => {
    const c = stewardCycle({ rows: [row('a', 'TC'), row('b', 'GUARDIAN')], drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy });
    expect(c.kpi).toBe(0); expect(c.prescriptions).toEqual([]);
  });

  test('drift: a registered trigger whose declaration is refused → reregister (GUARDIAN) · never-registered → declaration-fix (owner) · events-only = info only', () => {
    const drift: DriftRow[] = [
      { graphId: 'live-one', file: 'graphs/x.yaml', registrySha: 'abc', why: 'trigger live-one: goal missing', owner: 'TC' },
      { graphId: 'never', file: 'graphs/y.yaml', registrySha: null, why: 'trigger never: owner missing', owner: 'TC' },
      { graphId: 'ev', file: 'graphs/z.yaml', registrySha: null, why: `trigger ev: loop.trigger ${policy.eventOnlyWhy}`, owner: 'TC' },
    ];
    expect(drift.map(d => classifyDrift(d, policy))).toEqual(['stale-registered', 'never-registered', 'event-only']);
    const c = stewardCycle({ rows: [row('live-one', 'TC')], drift, actors, prevRetryWait: {}, nowMs: NOW, policy });
    const tc = c.lanes.find(l => l.owner === 'TC')!;
    expect(tc.breaches).toContain('drift');
    expect(c.totals).toMatchObject({ driftStale: 1, driftNever: 1, eventOnly: 1 });
    expect(c.prescriptions.map(p => [p.kind, p.to, p.graphIds])).toEqual([['reregister', 'GUARDIAN', ['live-one']], ['declaration-fix', 'TC', ['never']]]);
  });

  test('retry-wait spike: +5 since last cycle breaches even under the ratio cap → cause card to the lane owner', () => {
    const rows = [...Array.from({ length: 30 }, (_, i) => row(`g${i}`, 'GUARDIAN')), ...Array.from({ length: 6 }, (_, i) => row(`r${i}`, 'GUARDIAN', { lastStatus: 'retry-wait' }))];
    const calm = stewardCycle({ rows, drift: [], actors, prevRetryWait: { GUARDIAN: 6 }, nowMs: NOW, policy });
    expect(calm.kpi).toBe(0);                                  // 6/36 = 17% < 25% · no change
    const spike = stewardCycle({ rows, drift: [], actors, prevRetryWait: { GUARDIAN: 1 }, nowMs: NOW, policy });
    const g = spike.lanes.find(l => l.owner === 'GUARDIAN')!;
    expect(g.retryWaitDelta).toBe(5); expect(g.breaches).toEqual(['retry-wait']);
    expect(spike.prescriptions).toHaveLength(1);
    expect(spike.prescriptions[0]).toMatchObject({ kind: 'cause-card', to: 'GUARDIAN', count: 6 });
    expect(spike.prescriptions[0]!.why).toContain('실패 재시도 6/36 (+5)');
  });

  test('exception and fire lag (vs the trigger own cadence) → one cause card listing both', () => {
    const rows = [row('ex', 'COS', { lastStatus: 'exception' }), row('late', 'COS', { lastAt: new Date(NOW - 4 * HOUR).toISOString() }), row('unknown-cadence', 'COS', { lastAt: '2026-11-01T00:00:00Z', cadenceMs: null })];
    const c = stewardCycle({ rows, drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy });
    const cos = c.lanes.find(l => l.owner === 'COS')!;
    expect(cos.lagging).toEqual(['late']);                    // unknown cadence is never aged
    expect(cos.breaches).toEqual(['exception', 'lag']);
    expect(c.prescriptions.map(p => [p.kind, p.graphIds])).toEqual([['cause-card', ['ex', 'late']]]);
  });

  test('owner gap: OP (not an executor) or an address missing from the map → reassign-owner to OP · the lane own cause cards also go to OP', () => {
    const rows = [row('op1', 'OP'), row('op2', 'OP', { lastStatus: 'exception' }), row('ghost1', 'GHOST'), row('old', 'OP', { stage: 'retired' })];
    const c = stewardCycle({ rows, drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy });
    expect(c.lanes.find(l => l.owner === 'OP')!.ownerGap).toBe(true);
    expect(c.lanes.find(l => l.owner === 'GHOST')!.ownerGap).toBe(true);
    const rx = c.prescriptions.map(p => [p.lane, p.kind, p.to, p.graphIds]);
    expect(rx).toContainEqual(['OP', 'reassign-owner', 'OP', ['op1', 'op2']]);   // retired rows are not proposed
    expect(rx).toContainEqual(['OP', 'cause-card', 'OP', ['op2']]);
    expect(rx).toContainEqual(['GHOST', 'reassign-owner', 'OP', ['ghost1']]);
    expect(c.totals.ownerGapTriggers).toBe(3);   // retired rows are not work to reassign
    // an unreadable map never invents a gap for a real owner
    const blind = stewardCycle({ rows: [row('g', 'GHOST')], drift: [], actors: null, prevRetryWait: {}, nowMs: NOW, policy });
    expect(blind.lanes[0]!.ownerGap).toBe(false);
  });

  test('owner case: a lower-case owner is its upper-case liaison lane, not an owner gap (r1 should)', () => {
    const c = stewardCycle({ rows: [row('g1', 'guardian'), row('g2', 'GUARDIAN')], drift: [{ graphId: 'd', file: 'x', registrySha: null, why: 'owner', owner: 'guardian' }], actors, prevRetryWait: {}, nowMs: NOW, policy });
    expect(c.lanes.map(l => [l.owner, l.registered, l.ownerGap])).toEqual([['GUARDIAN', 2, false]]);
  });

  test('policy: schema 1 required · KPI line names every number', () => {
    expect(() => parseStewardPolicy('schema: 2\n')).toThrow('schema');
    const line = stewardLine(stewardCycle({ rows: [row('a', 'TC', { lastStatus: 'retry-wait' })], drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy }));
    expect(line).toContain('레인 1(이상 1)'); expect(line).toContain('실패 재시도 1(100%)'); expect(line).toContain('처방 1');
  });

  test('drift batch: only the newest install pass counts', () => {
    expect(lastDriftBatch([{ at: '2026-12-16T00:00:00Z', n: 1 }, { at: '2026-12-17T00:00:00Z', n: 2 }, { at: '2026-12-17T00:00:00Z', n: 3 }]).map(r => r.n)).toEqual([2, 3]);
  });
});

describe('TRIGGER-STEWARD-MULTILANE — live cycle on a temp state root', () => {
  test('reads the real drift log path · writes page/facts/state/rows in its own home · the same rows are not written twice in the window', async () => {
    const root = tmp();
    mkdirSync(join(root, 'loop-logs'), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, 'loop-logs', 'elanous-loop-trigger-declaration-drift.log'), [
      { at: '2026-12-16T00:00:00Z', graphId: 'old', file: 'graphs/none.yaml', registrySha: null, why: 'x' },
      { at: '2026-12-17T00:00:00Z', graphId: 'never', file: 'graphs/none.yaml', registrySha: null, why: 'owner missing' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n', { mode: 0o644 });
    const drift = await readDriftBatch(root);
    expect(drift.map(d => [d.graphId, d.owner])).toEqual([['never', null]]);
    const rows = [row('r1', 'TC', { lastStatus: 'retry-wait' })];
    const first = await runStewardCycle({ stateRoot: root, now: new Date(NOW), policy, read: { rows, drift, actors } });
    expect(first.written).toBe(first.cycle.prescriptions.length);
    expect(first.cycle.prescriptions.map(p => p.kind).sort()).toEqual(['cause-card', 'declaration-fix']);   // lane «?» has no registered trigger → nothing to reassign
    const home = stewardHome(root);
    expect(readFileSync(join(home, 'latest.md'), 'utf8')).toContain('| TC |');
    const again = await runStewardCycle({ stateRoot: root, now: new Date(NOW + 30 * 60_000), policy, read: { rows, drift, actors } });
    expect(again.written).toBe(0);
    expect(readFileSync(join(home, 'prescriptions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(first.written);
    expect(readFileSync(join(home, 'facts.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).retryWait).toMatchObject({ TC: 1 });
  });

  test('registry read door is read-only (no schema write on the live file) · no registry = «미측정» (KPI unknown, never 0)', async () => {
    const root = tmp();
    openTriggerRegistry(root).close();                     // a real registry file (the fixture, written by the register door)
    const file = join(root, 'graph-trigger-registry.db');
    const before = createHash('sha256').update(readFileSync(file)).digest('hex'); const mtime = statSync(file).mtimeMs;
    expect(await readRegistryRows(root, policy, new Date(NOW))).toEqual([]);
    expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(before);
    expect(statSync(file).mtimeMs).toBe(mtime);
    const empty = tmp();
    expect(await readRegistryRows(empty, policy, new Date(NOW))).toBeNull();
    const run = await runStewardCycle({ stateRoot: empty, now: new Date(NOW), policy, read: { drift: [], actors } });
    expect(run.unmeasured).toBe('registry-missing');
    expect(run.line).toContain('미측정');
    const body = createTriggerStewardBody({ stateRoot: empty, card: { id: 'trigger-steward' } as never }, { run: () => Promise.resolve(run) });
    expect((await body.observe({ now: new Date(NOW) } as never)).kpi).toBeNull();
  });

  test('the shared kind body: KPI = unhealthy lanes · subjects = breaching lanes · plan records only when rows were written', async () => {
    const root = tmp();
    const body = createTriggerStewardBody({ stateRoot: root, card: { id: 'trigger-steward' } as never },
      { run: now => runStewardCycle({ stateRoot: root, now, policy, read: { rows: [row('x', 'TC', { lastStatus: 'exception' })], drift: [], actors } }) });
    const obs = await body.observe({ now: new Date(NOW) } as never);
    expect(obs.kpi).toBe(1);
    expect(obs.subjects.map(s => s.id)).toEqual(['TC']);
    const plan = await body.plan(obs, { now: new Date(NOW) } as never);
    expect(plan.map(p => p.action)).toEqual(['record']);
    const r = await body.actions.record!.run(plan[0]!.target, { now: new Date(NOW), obs, by: "test" } as never);
    expect(r.ok).toBe(true);
  });
});

const CAP = (n: number): string => `deferred: run_concurrency.hq_max=19 − supervisor reserve 11 − landing critical reserve 1 reached (live=${n}, pending=0)`;
const facts = (o: Partial<CapacityFacts> = {}): CapacityFacts => ({ owner: 'GUARDIAN', windowH: 12, loadPerCpu: 2.3, ordinarySlots: 7,
  reserve: { slots: 11, mean: 7, p90: 11, fullPct: 16 },
  graphs: [
    { graphId: 'backup-t1', owner: 'GUARDIAN', member: true, memberWhy: 'listed', runs: 65, hours: 8.9, meanSec: 464 },
    { graphId: 'land-graph', owner: 'TRAIN-MANAGER', member: true, memberWhy: 'derived', runs: 146, hours: 5, meanSec: 115 },
    { graphId: 'fleet-conductor', owner: 'DSP', member: true, memberWhy: 'listed', runs: 72, hours: 5.4, meanSec: 253 },
    { graphId: 'stray', owner: 'TC', member: true, memberWhy: null, runs: 20, hours: 3, meanSec: 540 },
    { graphId: 'land-repair-organ', owner: 'RUN-DOCTOR', member: false, memberWhy: null, runs: 15, hours: 8.2, meanSec: 1974 },
    { graphId: 'quick', owner: 'TC', member: false, memberWhy: null, runs: 300, hours: 4, meanSec: 48 },
  ], ...o });

describe('TRIGGER-STEWARD-MULTILANE 2차 — capacity waits vs failure retries · capacity prescription', () => {
  test('a run_concurrency deferral is a capacity wait (not a lane breach) · anything else in retry-wait is a failure retry', () => {
    expect(classifyWait(CAP(16), policy)).toBe('capacity:hq_max');
    expect(classifyWait('deferred: run_concurrency.start_rate.max=14 − supervisor_max 8 reached', policy)).toBe('capacity:start_rate');
    expect(classifyWait('deferred: run_concurrency.supervisor_reserve 11/11 full', policy)).toBe('capacity:reserve');
    expect(classifyWait('graph run failed: install: rail run: rolled back', policy)).toBe('failure');
    const rows = [...Array.from({ length: 4 }, (_, i) => row(`c${i}`, 'GUARDIAN', { lastStatus: 'retry-wait', lastError: CAP(16) })), row('f', 'GUARDIAN', { lastStatus: 'retry-wait', lastError: 'boom' }), ...Array.from({ length: 5 }, (_, i) => row(`ok${i}`, 'GUARDIAN'))];
    const c = stewardCycle({ rows, drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy });
    const g = c.lanes[0]!;
    expect(g.capacityWait).toHaveLength(4); expect(g.retryWait).toEqual(['f']);
    expect(g.breaches).toEqual([]);                 // 1/10 failure retries ≤ 25 % — the 4 capacity waits are not this lane's fault
    expect(c.totals).toMatchObject({ capacityWait: 4, retryWait: 1, capacityByClass: { 'capacity:hq_max': 4 } });
  });

  test('capacity waits ≥ wait_min → ONE row to the policy owner: declared long-run member shrinks (keeps its seat) · undeclared member re-examined · CPU · reserve use · offload', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(`c${i}`, i % 2 ? 'OP' : 'GUARDIAN', { lastStatus: 'retry-wait', lastError: CAP(16) }));
    const c = stewardCycle({ rows, drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy, capacity: facts() });
    const cap = c.prescriptions.filter(p => p.kind === 'capacity');
    expect(cap).toHaveLength(1);
    expect(cap[0]).toMatchObject({ key: 'HQ|capacity', to: 'GUARDIAN', count: 12, graphIds: ['backup-t1', 'stray', 'land-repair-organ'] });
    const why = cap[0]!.why;
    expect(why).toContain('backup-t1 예약 유지(선언 listed) · 점유 줄이기 — 창 12h 안 점유 8.9h · 런 65 · 1회 평균 464s(런 전체 길이) → 증분·원격 실행·압축 창');
    expect(why).not.toMatch(/× \d+회 =/);   // no «mean × runs = occupancy» equation (a run started before the window breaks it)
    expect(why).toContain('stray 이 선언 사유 없이 감독 예약 칸을 12h 중 3h 점유(20회) → 예약 자격 재검토');
    expect(why).not.toContain('land-graph'); expect(why).not.toContain('fleet-conductor');   // declared members with short runs are not flagged
    expect(why.indexOf('backup-t1')).toBeLessThan(why.indexOf('CPU 가 병목'));
    expect(why).toContain('칸 증설은 역효과'); expect(why).toContain('감독 예약 11 중 평균 7 · p90 11 사용 · 가득 16% → 예약 재배분');
    expect(why).toContain('land-repair-organ(RUN-DOCTOR · 8.2h · 평균 1974s)');
    expect(why).not.toContain('quick(');            // short runs are not offload candidates
    expect(cap[0]!.evidence).toMatchObject({ loadPerCpu: 2.3, ordinarySlots: 7, capacityWait: 12 });
    // under the floor, or no facts → no capacity row (never a row from an unmeasured window)
    expect(stewardCycle({ rows: rows.slice(0, 5), drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy, capacity: facts() }).prescriptions.filter(p => p.kind === 'capacity')).toEqual([]);
    expect(stewardCycle({ rows, drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy, capacity: null }).prescriptions.filter(p => p.kind === 'capacity')).toEqual([]);
    // low load: no «CPU bottleneck» claim
    const calm = stewardCycle({ rows, drift: [], actors, prevRetryWait: {}, nowMs: NOW, policy, capacity: facts({ loadPerCpu: 0.6 }) }).prescriptions.find(p => p.kind === 'capacity')!;
    expect(calm.why).not.toContain('CPU 가 병목');
  });

  test('drift: rows the registry already answers are resolved · a batch older than drift_batch_max_age_h is unmeasured (not stuck)', () => {
    const drift: DriftRow[] = [
      { graphId: 'rereg', file: 'x', registrySha: 'old', why: 'goal', owner: 'TC', at: '2026-12-17T00:30:00Z' },
      { graphId: 'now-reg', file: 'y', registrySha: null, why: 'owner', owner: 'TC', at: '2026-12-17T00:30:00Z' },
      { graphId: 'still', file: 'z', registrySha: null, why: 'owner', owner: 'TC', at: '2026-12-17T00:30:00Z' },
    ];
    const rows = [row('rereg', 'TC', { declSha: 'new' }), row('now-reg', 'TC')];
    const c = stewardCycle({ rows, drift, actors, prevRetryWait: {}, nowMs: NOW, policy });
    expect(c.totals).toMatchObject({ driftResolved: 2, driftNever: 1, driftStale: 0, driftUnmeasuredH: null });
    const old = stewardCycle({ rows, drift: drift.map(d => ({ ...d, at: '2026-12-16T12:00:00Z' })), actors, prevRetryWait: {}, nowMs: NOW, policy });
    expect(old.totals.driftUnmeasuredH).toBe(13);
    expect(old.totals.driftNever + old.totals.driftStale).toBe(0);
    expect(stewardLine(old)).toContain('드리프트 ?(묶음 13h 낡음)');
  });

  test('owner gap: a retired-only lane and events-only drift are not work to reassign', () => {
    const drift: DriftRow[] = [{ graphId: 'ev', file: 'e', registrySha: null, why: `x ${policy.eventOnlyWhy}`, owner: 'GHOST' }];
    const c = stewardCycle({ rows: [row('old', 'RES', { stage: 'retired' })], drift, actors, prevRetryWait: {}, nowMs: NOW, policy });
    expect(c.kpi).toBe(0); expect(c.prescriptions).toEqual([]);
  });

  test('declOwner reads an absolute declaration path as well as a repo-relative one', () => {
    const root = tmp();
    writeFileSync(join(root, 'abs.yaml'), 'graph_id: abs\nloop:\n  owner: GUARDIAN\n');
    expect(declOwner(join(root, 'abs.yaml'))).toBe('GUARDIAN');
    expect(declOwner('abs.yaml', root)).toBe('GUARDIAN');
    expect(declOwner('missing.yaml', root)).toBeNull();
  });

  test('dedup comes from the prescription ledger: state.json lost after the append → the next cycle writes 0 rows', async () => {
    const root = tmp();
    const rows = [row('x', 'TC', { lastStatus: 'exception' })];
    const first = await runStewardCycle({ stateRoot: root, now: new Date(NOW), policy, read: { rows, drift: [], actors, capacity: null } });
    expect(first.written).toBe(1);
    rmSync(join(stewardHome(root), 'state.json'));    // the crash window between the ledger append and the state write
    const again = await runStewardCycle({ stateRoot: root, now: new Date(NOW + 60_000), policy, read: { rows, drift: [], actors, capacity: null } });
    expect(again.written).toBe(0);
    expect(writtenFromLedger([{ key: 'a', at: '2026-12-17T00:00:00Z', graphIds: ['1'] }, { key: 'a', at: '2026-12-17T01:00:00Z', graphIds: ['2'] }])).toEqual({ a: { at: '2026-12-17T01:00:00Z', ids: '2' } });
  });

  test('capacity facts from a real registry file (read-only): occupancy per graph · absent launch table = unmeasured · owner falls back to GUARDIAN', async () => {
    const root = tmp();
    openTriggerRegistry(root).close();
    expect(launchesSince(new Database(':memory:'), '2026-12-17T00:00:00Z')).toBeNull();   // no launch table = unmeasured
    const db = new Database(join(root, 'graph-trigger-registry.db'));
    ensureLaunchTable(db);
    const ins = db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    ins.run('r1', 'heavy', 'w', 1, 'k1', 'g', new Date(NOW - 2 * 3_600_000).toISOString(), 3600, 'done', new Date(NOW - 3_600_000).toISOString(), '{}');
    ins.run('r2', 'heavy', 'w2', 1, 'k2', 'g', new Date(NOW - 30 * 60_000).toISOString(), 3600, 'running', null, '{}');
    db.close();
    const f = (await readCapacityFacts(root, policy, [row('heavy', 'tc')], new Date(NOW), { loadPerCpu: 1, owner: 'GUARDIAN' }))!;
    const h = f.graphs.find(g => g.graphId === 'heavy')!;
    expect(h.runs).toBe(2); expect(Math.round(h.hours * 10) / 10).toBe(1.5); expect(h.owner).toBe('TC');
    expect(await capacityOwner(policy)).toBe('GUARDIAN');   // no liaison domain holds trigger-registry.yaml today → the policy fallback
  });
});

describe('TRIGGER-STEWARD-MULTILANE 2차 r1 — must 3 ⊕ should 2', () => {
  test('m1: a launch started BEFORE the window and holding a reserve seat through it is counted (overlap hours) — the biggest occupier is not absent', async () => {
    const root = tmp();
    openTriggerRegistry(root).close();
    const db = new Database(join(root, 'graph-trigger-registry.db'));
    ensureLaunchTable(db);
    const ins = db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    ins.run('old', 'long', 'w', 1, 'k', 'g', new Date(NOW - 14 * 3_600_000).toISOString(), 99999, 'running', null, '{}');   // 2 h before the 12 h window
    db.close();
    const f = (await readCapacityFacts(root, policy, [row('long', 'GUARDIAN')], new Date(NOW), { loadPerCpu: 1, owner: 'GUARDIAN' }))!;
    const g = f.graphs.find(x => x.graphId === 'long')!;
    expect(g.runs).toBe(1);
    expect(Math.round(g.hours)).toBe(12);            // the overlap, not 0 and not 14
    expect(Math.round(g.meanSec / 3600)).toBe(14);   // the run's whole length
  });

  test('m2: the run_concurrency owner needs `<file>#run_concurrency` (or the whole file) — a right on another key of the same file is not ownership', async () => {
    const map = (rights: string[]) => parseLiaisonMap(['schema: liaison-map/1', 'actors:',
      '  OP: { kind: seat, area: a, answerable: true, sla_min: 15, up: null }',
      '  RAIL: { kind: loop, area: b, answerable: budget, sla_min: 30, up: OP }',
      '  RES: { kind: loop, area: c, answerable: budget, sla_min: 30, up: OP }',
      'rnr:', '  domains:',
      '    other-key:', '      kind: ops', '      A: RAIL', `      action_rights: { commands: [x], ledgers: [], policies: [${rights[0]}] }`,
      '    the-key:', '      kind: ops', '      A: RES', `      action_rights: { commands: [x], ledgers: [], policies: [${rights[1]}] }`, ''].join('\n')).map;
    expect(await capacityOwner(policy, map(['graphs/policies/trigger-registry.yaml#run_timeout', 'graphs/policies/trigger-registry.yaml#run_concurrency']))).toBe('RES');
    expect(await capacityOwner(policy, map(['graphs/policies/trigger-registry.yaml#run_timeout', 'graphs/policies/other.yaml']))).toBe('GUARDIAN');
    expect(await capacityOwner(policy, map(['graphs/policies/other.yaml', 'graphs/policies/trigger-registry.yaml']))).toBe('RES');   // whole file
  });

  test('m3: dedup reads the ledger back to the reopen cut, not a fixed 512 KiB tail — a row pushed past 512 KiB still suppresses a repeat', async () => {
    const root = tmp();
    const rows = [row('x', 'TC', { lastStatus: 'exception' })];
    const first = await runStewardCycle({ stateRoot: root, now: new Date(NOW), policy, read: { rows, drift: [], actors, capacity: null } });
    expect(first.written).toBe(1);
    const ledger = join(stewardHome(root), 'prescriptions.jsonl');
    const filler = JSON.stringify({ at: new Date(NOW + 1000).toISOString(), key: 'other|x', graphIds: ['y'], pad: 'p'.repeat(900) }) + '\n';
    writeFileSync(ledger, readFileSync(ledger, 'utf8') + filler.repeat(800));   // ~750 KiB after the row
    expect(statSync(ledger).size).toBeGreaterThan(700 * 1024);
    rmSync(join(stewardHome(root), 'state.json'));   // state lost AND the row pushed past 512 KiB — the ledger alone must suppress the repeat
    const again = await runStewardCycle({ stateRoot: root, now: new Date(NOW + 60_000), policy, read: { rows, drift: [], actors, capacity: null } });
    expect(again.written).toBe(0);
    // the cut not reached within the scan cap = unmeasured (null) → the cycle writes nothing rather than repeating
    expect(ledgerSince(ledger, '2000-01-01T00:00:00Z', 128 * 1024, 64 * 1024)).toBeNull();
    expect(ledgerSince(join(root, 'none.jsonl'), '2000-01-01T00:00:00Z', 1024)).toEqual([]);
  });

  test('r1b ②: a chunk edge inside a multi-byte graphId (한글) does not break the row — every chunk size reads the same rows', () => {
    const root = tmp(); const path = join(root, 'p.jsonl');
    const rowsIn = Array.from({ length: 30 }, (_, i) => ({ at: `2026-12-17T00:${String(i).padStart(2, '0')}:00Z`, key: `레인|원인-${i}`, graphIds: [`트리거-한글-${i}`] }));
    writeFileSync(path, rowsIn.map(r => JSON.stringify(r)).join('\n') + '\n');
    for (const chunk of [3, 5, 7, 11, 64, 4096]) {
      const got = ledgerSince(path, '2026-12-17T00:10:00Z', 1 << 20, chunk)!;
      expect(got.map(r => r.key)).toEqual(rowsIn.slice(10).map(r => r.key));
    }
  });

  test('should: the admission\'s own refusal texts (hq_max · reserve · yield_last · start_rate) classify as capacity through the registry prefix', () => {
    const run = loadRunTimeoutPolicy();
    const derived = { ...run, reserve: deriveReserveMembers(run.reserve!, join(import.meta.dir, '../../../graphs/loop-agents')) };
    const p = classifyReserve(derived, []);
    const member = p.reserve!.graphs[0]!;
    const full = Array.from({ length: p.hqMax }, (_, i) => ({ graphId: i < p.reserve!.slots ? member : `o${i}`, live: true }));
    const refusals: string[] = [];
    const ord = admitLaunch(p, 'ordinary-x', full); if (!ord.ok) refusals.push(ord.why);
    const sup = admitLaunch(p, member, full); if (!sup.ok) refusals.push(sup.why);
    const last = p.reserve!.yieldLast?.graphs[0];
    if (last) { const y = admitLaunch(p, last, full.slice(0, p.reserve!.slots - 1).concat([{ graphId: 'o-a', live: true }])); if (!y.ok) refusals.push(y.why); }
    const gate = startRateGate(p.startRate!, { load1: 0, ncpu: 18 }, () => 999, () => 999);
    for (const why of [gate.admit(false), gate.admit(true)]) if (why) refusals.push(why);
    expect(refusals.length).toBeGreaterThanOrEqual(3);
    // trigger-registry.ts writes `deferred: ${why}` — the same text the steward reads from the fire row
    for (const why of refusals) expect(classifyWait(`deferred: ${why}`, policy)).not.toBe('failure');
    expect(refusals.some(w => classifyWait(`deferred: ${w}`, policy) === 'capacity:start_rate')).toBe(true);
    expect(refusals.some(w => classifyWait(`deferred: ${w}`, policy) === 'capacity:reserve')).toBe(true);
  });
});
