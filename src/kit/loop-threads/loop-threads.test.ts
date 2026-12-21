// COS-LOOP-V4 — the shared pieces under unit test: the threads declaration · backlog → incident · stall watch · calibration lag ·
// owner delegation · OP inbound count · the COS door while COS is stale. Expected values are independent literals.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { parseLoopThreads, readLoopThreads, stalledLoopAgents, stallIncident, threadBacklog, watchRunDoctor, type LoopThreadsDecl } from './index.js';
import { calibrationLag, type PhaseRow } from '../op-phase/index.js';
import { delegateRoute, signalCandidates } from '../decision-routing/mail-delegate.js';
import { parseDecisionRouting } from '../decision-routing/index.js';
import { opInbound } from '../decision-routing/op-inbound.js';
import { cosDoorPolicyFrom, cosDoorVerdict } from '../mail-door/cos-door.js';

const REPO = join(import.meta.dir, '../../..');
const MIN = 60_000; // 출처: 내부 문서 `LOOP-AGENT-V4` §7 (test clock unit · one minute in ms)

test('the shipped run-doctor declaration: repair thread · self stall 15 min · backlog 3', () => {
  const d = readLoopThreads('run-doctor', join(REPO, 'graphs', 'loop-agents'))!;
  expect(d.threads.map(t => `${t.id}:${t.mode}:${t.budgetSec}:${t.lagTargetMin}`)).toEqual(['repair:in-tick:60:15']);
  expect([d.incidentOwner, d.stallAfterMin, d.backlogTicks]).toEqual(['RUN-DOCTOR', 15, 3]);
});

test('the shipped steward-mail declaration: three threads · RUN-DOCTOR · 15 min stall · 3 ticks', () => {
  const d = readLoopThreads('steward-mail', join(REPO, 'graphs', 'loop-agents'))!;
  expect(d.threads.map(t => `${t.id}:${t.mode}:${t.budgetSec}:${t.lagTargetMin}`)).toEqual(['classify:in-tick:75:15', 'delegate:in-tick:15:15', 'calibrate:trigger:0:70']);
  expect([d.incidentOwner, d.stallAfterMin, d.backlogTicks, d.threads[2]!.trigger]).toEqual(['RUN-DOCTOR', 15, 3, 'op-phase-calibrate']);
});

test('a refused declaration names its rows', () => {
  const r = parseLoopThreads({ policies: {}, threads: { incident_owner: 'run doctor', stall_after_min: '$policies.nope', backlog_ticks: 2, list: [{ id: 'x', mode: 'trigger', budget_sec: 0, lag_target_min: 5 }] } });
  expect(r.decl).toBe(null);
  expect(r.errors).toEqual(['threads.incident_owner: one seat address', 'threads.stall_after_min: a number ≥ 1 (or $policies.<name>)', 'threads x: trigger mode names its trigger id']);
  expect(parseLoopThreads({ policies: {} }).decl).toBe(null);
});

const decl: LoopThreadsDecl = { incidentOwner: 'RUN-DOCTOR', stallAfterMin: 15, backlogTicks: 3,
  threads: [{ id: 'classify', mode: 'in-tick', budgetSec: 60, lagTargetMin: 15, trigger: null, what: 'c' }, { id: 'calibrate', mode: 'trigger', budgetSec: 0, lagTargetMin: 70, trigger: 'op-phase-calibrate', what: 'k' }] };

test('backlog: 3 ticks over target → one incident · recovery resets · unknown keeps the count', () => {
  let prev: Record<string, number> = {};
  const lines: string[] = [];
  for (const lag of [20, 30, null, 40, 5]) {
    const r = threadBacklog('steward-mail', decl, [{ id: 'classify', usedSec: 1, budgetSec: 60, lagMin: lag, done: 1, deferred: 2 }, { id: 'calibrate', usedSec: null, budgetSec: 0, lagMin: 10, done: 1, deferred: 0 }], prev);
    prev = r.next;
    lines.push(`${r.next.classify}/${r.incidents.map(i => `${i.key}@${i.owner}`).join(',')}`);
  }
  expect(lines).toEqual(['1/', '2/', '2/', '3/loop-thread-backlog:steward-mail:classify@RUN-DOCTOR', '0/']);
});

test('stall watch: only agents with threads · a tick older than stall_after_min · never ticked is not a stop', () => {
  const root = mkdtempSync(join(tmpdir(), 'loop-threads-'));
  try {
    const defs = join(root, 'defs');
    const doc = (owner: string) => 'policies: { s: 15, b: 3 }\nthreads:\n  incident_owner: OWNER\n  stall_after_min: $policies.s\n  backlog_ticks: $policies.b\n  list:\n    - { id: classify, mode: in-tick, budget_sec: 60, lag_target_min: 15 }\n'.replace('OWNER', owner);
    for (const [id, text] of [['cos', doc('RUN-DOCTOR')], ['quiet', doc('RUN-DOCTOR')], ['plain', 'policies: {}\n'], ['fresh', doc('TC')]] as const) { mkdirSync(join(defs, id), { recursive: true }); writeFileSync(join(defs, id, 'agent.yaml'), text); }
    const now = Date.parse('2026-12-02T08:00:00Z');
    const state = join(root, 'state');
    for (const [id, at] of [['cos', '2026-12-02T07:40:00Z'], ['quiet', '2026-12-02T07:50:00Z'], ['plain', '2026-12-01T00:00:00Z']] as const) {
      mkdirSync(join(state, 'loop-agents', id), { recursive: true }); writeFileSync(join(state, 'loop-agents', id, 'last-tick.json'), JSON.stringify({ at }));
    }
    const s = stalledLoopAgents(state, defs, now);
    expect(s).toEqual([{ agent: 'cos', ageMin: 20, stallAfterMin: 15, owner: 'RUN-DOCTOR' }]);
    expect([stallIncident(s[0]!).key, stallIncident(s[0]!).owner]).toEqual(['loop-stalled:cos', 'RUN-DOCTOR']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('independent run-doctor watch: seeds 1–5 open one SUP incident only when the main tick is past its budget', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-doctor-watch-'));
  const defs = join(REPO, 'graphs', 'loop-agents');
  const now = Date.parse('2026-12-08T09:00:00Z');
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const fresh = watchRunDoctor(root, defs, now, () => (seed - 1) * MIN);
      expect(fresh).toMatchObject({ stalled: false, incident: null, stallAfterMin: 15 });
      const stopped = watchRunDoctor(root, defs, now, () => (15 + seed) * MIN);
      expect(stopped.stalled).toBe(true);
      expect(stopped.incident).toMatchObject({ key: 'loop-stalled:run-doctor', owner: 'FED-AUDITOR', severity: 'P1' });
      expect(stopped.ageMin).toBe(15 + seed);
      const again = watchRunDoctor(root, defs, now, () => (15 + seed) * MIN);
      expect(again.incident?.key).toBe(stopped.incident?.key);
    }
    expect(watchRunDoctor(root, defs, now, () => null).stalled).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const job = (at: string, key: string, state: string): PhaseRow => ({ v: 1, id: `job-${at}-${key}`, type: 'job', at, by: 'COS', why: 'w', kind: 'phase-dryrun', launchKey: key, state } as unknown as PhaseRow);
const rec = (at: string): PhaseRow => ({ v: 1, id: `cal-${at}`, type: 'calibration', at, by: 'COS', why: 'w', decision: 'recommended', phase: 'NORMAL' } as unknown as PhaseRow);

test('calibration lag: outstanding job age ⊕ overdue recommendation · nothing yet = unknown', () => {
  const now = Date.parse('2026-12-02T10:00:00Z');
  expect(calibrationLag([], 60, now)).toEqual({ lagMin: null, waiting: 0, lastAgeMin: null });
  expect(calibrationLag([rec('2026-12-02T09:30:00Z')], 60, now)).toEqual({ lagMin: 0, waiting: 0, lastAgeMin: 30 });
  expect(calibrationLag([rec('2026-12-02T07:30:00Z')], 60, now)).toEqual({ lagMin: 90, waiting: 0, lastAgeMin: 150 });
  const rows = [rec('2026-12-02T09:10:00Z'), job('2026-12-02T09:20:00Z', 'a', 'queued'), job('2026-12-02T09:40:00Z', 'a', 'running'), job('2026-12-02T09:00:00Z', 'b', 'queued'), job('2026-12-02T09:05:00Z', 'b', 'collected')];
  expect(calibrationLag(rows, 60, now)).toEqual({ lagMin: 40, waiting: 1, lastAgeMin: 50 });
});

const routing = parseDecisionRouting(readFileSync(join(REPO, 'graphs', 'policies', 'decision-routing.yaml'), 'utf8')).routing;

test('delegation: structured signals only · first_class / unrouted / own-owner stay with OP', () => {
  expect(signalCandidates({ from: 'X', refs: ['msg:4', 'incident:pregate-stuck:41', 'door-tier:important', 'claim-for-failed'], handReason: 'WAIT' })).toEqual(['pregate-stuck:41', 'claim-for-failed', 'wait']);
  const r = (refs: string[], from = 'ORCHESTRATOR') => { const x = delegateRoute(routing, { from, refs }, 'OP'); return x ? `${x.kind}→${x.to}@${x.dueMin}` : 'OP'; };
  expect(r(['incident:pregate-stuck:41'])).toBe('land-slot→TRAIN-MANAGER@15');
  expect(r(['claim-for-failed:HAND-3'])).toBe('hand-assign→DSP@10');
  expect(r(['decision-kind:judge'])).toBe('judge→JUDGE-BUTLER@15');
  expect(r(['decision-kind:org'])).toBe('OP');
  expect(r(['some-unknown-ref'])).toBe('OP');
  expect(r(['claim-for-failed:HAND-3'], 'DSP')).toBe('OP');
  expect(delegateRoute(null, { from: 'X', refs: ['claim-for-failed'] }, 'OP')).toBe(null);
});

test('OP inbound: stored recipient OP only · doorkeeper · self · crown · human are not bypass', () => {
  const now = Date.parse('2026-12-02T12:00:00Z'); const start = now - 12 * 3_600_000;
  const m = (id: number, from: string, to = 'OP', extra: Record<string, unknown> = {}) => ({ id, from, to, createdAt: '2026-12-02T06:00:00Z', ...extra });
  const r = opInbound([m(1, 'COS'), m(2, 'RLA'), m(3, 'RLA'), m(4, 'OP'), m(5, 'CLAUDE-OP', 'OP', { crownDirective: 'x' }), m(6, 'AUD'), m(7, 'HAND-1', 'COS'), m(8, 'SIGNAL-DIGEST'), m(9, 'TG', 'OP', { origin: { kind: 'human' } })], now, start);
  expect(r).toEqual({ total: 8, bypass: 3, perDay: 16, bypassShare: 0.375, topBypass: ['RLA 2', 'AUD 1'] });
});

test('COS door while COS is stale (stale_mode first-class): first-class passes · the rest held in COS · past open-after → old fail-open', () => {
  const p = cosDoorPolicyFrom({ version: 1, seat: 'OP', steward: 'COS', steward_agent: 'steward-mail', stale_after_min: 15, stale_mode: 'first-class', stale_open_after_min: 120, urgent_reasons: ['crown', 'p0'], important_reasons: ['hand', 'decision'] })!;
  const wake = (reason: string) => ({ verdict: 'wake-now' as const, reason });
  const post = (extra: Record<string, unknown> = {}) => ({ from: 'HAND-01', to: 'OP', refs: [], ...extra });
  expect(cosDoorVerdict(p, post({ intent: 'decision' }), wake('decision'), 20 * MIN)).toEqual({ action: 'pass', why: 'first-class card (steward stale 20m)' });
  expect(cosDoorVerdict(p, post({ kind: 'request' }), wake('hand'), 20 * MIN)).toEqual({ action: 'steward', to: 'COS', tier: 'held' });
  expect(cosDoorVerdict(p, post({ kind: 'status' }), { verdict: 'digest', reason: 'info' }, 20 * MIN)).toEqual({ action: 'steward', to: 'COS', tier: 'held' });
  expect(cosDoorVerdict(p, post(), wake('crown'), 20 * MIN)).toEqual({ action: 'pass', why: 'urgent (crown)' });
  expect(cosDoorVerdict(p, post({ kind: 'status' }), { verdict: 'digest', reason: 'info' }, 121 * MIN)).toEqual({ action: 'open', why: 'steward stale 121m' });
  expect(cosDoorVerdict(p, post({ kind: 'status' }), { verdict: 'digest', reason: 'info' }, null)).toEqual({ action: 'open', why: 'steward never ticked' });
  expect(cosDoorVerdict(p, post({ kind: 'status' }), { verdict: 'digest', reason: 'info' }, 5 * MIN)).toEqual({ action: 'steward', to: 'COS', tier: 'routine' });
  // the shipped table carries the mode
  const shipped = cosDoorPolicyFrom(parse(readFileSync(join(REPO, 'graphs', 'policies', 'cos-door.yaml'), 'utf8')))!;
  expect([shipped.staleMode, shipped.staleOpenAfterMs]).toEqual(['first-class', 7_200_000]);
});
